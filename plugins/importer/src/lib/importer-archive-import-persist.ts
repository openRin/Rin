import type { ImportResultDTO } from "@openrin/contracts";
import { prepareCacheEpochBumpStatement } from "@openrin/core";
import {
  batchStatements,
  chunkArray,
  prepInsert,
  prepUpdate,
  type RinDatabase,
  type TableRow,
} from "@openrin/db";
import type { ServerEnv } from "@openrin/server";
import { prepareSyncTagsStatements } from "@openrin/server/entry-writer";
import { prepareSyncEntryFtsStatements } from "@openrin/server/fts";
import { enqueueTaskBatch, requireTaskQueue } from "@openrin/server/task-queue";
import type { RinArchiveData } from "./archive.ts";
import type { PreparedArchiveFeed } from "./importer-archive-import-content.ts";
import { importArchiveComments } from "./importer-archive-import-social.ts";
import { BATCH_CHUNK_SIZE, IN_QUERY_CHUNK_SIZE } from "./importer-archive-utils.ts";

export async function persistArchiveImport(params: {
  db: RinDatabase;
  d1: D1Database;
  env: ServerEnv["Bindings"];
  userId: number;
  archive: RinArchiveData;
  mediaInsertStmts: D1PreparedStatement[];
  feedsToInsert: PreparedArchiveFeed[];
  friendStmts: D1PreparedStatement[];
  momentStmts: D1PreparedStatement[];
  feedIdToEntryId: Map<number, number>;
  existingEntryIdBySlug: Map<string, number>;
  preExistingEntryIds: Set<number>;
  includeComments: boolean;
  allUsers: Array<{ id: number; username: string; display_name: string }>;
  stats: ImportResultDTO;
}): Promise<void> {
  const {
    db,
    d1,
    env,
    userId,
    archive,
    mediaInsertStmts,
    feedsToInsert,
    friendStmts,
    momentStmts,
    feedIdToEntryId,
    existingEntryIdBySlug,
    preExistingEntryIds,
    includeComments,
    allUsers,
    stats,
  } = params;

  if (feedsToInsert.length > 0 || momentStmts.length > 0) {
    requireTaskQueue(env);
  }

  const rootStmts: D1PreparedStatement[] = [
    ...mediaInsertStmts,
    ...feedsToInsert.map((f) =>
      prepInsert(
        db,
        "entries",
        {
          slug: f.slug,
          type: f.entryType,
          status: f.status,
          author_id: userId,
          cover_image: f.coverImage,
          pinned: f.pinned,
          listed: f.listed,
          published_at: f.publishedAt,
          created_at: f.createdAt,
          updated_at: f.updatedAt,
        },
        { returning: true },
      ),
    ),
    ...friendStmts,
    ...momentStmts,
  ];

  const feedInsertOffset = mediaInsertStmts.length;
  const momentInsertOffset = mediaInsertStmts.length + feedsToInsert.length + friendStmts.length;
  const rootResults = await batchStatements(db, rootStmts, BATCH_CHUNK_SIZE);

  const compileTasks: Array<{ type: string; data: Record<string, unknown> }> = [];
  for (let i = 0; i < momentStmts.length; i += 1) {
    const insertedMoment = rootResults[momentInsertOffset + i]?.results?.[0] as
      | TableRow<"moments">
      | undefined;
    if (insertedMoment) {
      compileTasks.push({ type: "moments:compile", data: { momentId: insertedMoment.id } });
    }
  }

  const nowIso = new Date().toISOString();
  const childStmts: D1PreparedStatement[] = [];
  for (let i = 0; i < feedsToInsert.length; i += 1) {
    const f = feedsToInsert[i]!;
    const inserted = rootResults[feedInsertOffset + i]?.results?.[0] as
      | TableRow<"entries">
      | undefined;
    if (!inserted) continue;

    if (f.feedId !== undefined) feedIdToEntryId.set(f.feedId, inserted.id);
    if (f.needsAutoIdSlug) {
      const idStr = String(inserted.id);
      const finalSlug = existingEntryIdBySlug.has(idStr) ? `post-${idStr}` : idStr;
      existingEntryIdBySlug.set(finalSlug, inserted.id);
      childStmts.push(prepUpdate(db, "entries", { slug: finalSlug }, { id: inserted.id }));
    }
    stats.importedEntries += 1;

    for (const tr of f.translations) {
      childStmts.push(
        prepInsert(db, "entry_translations", {
          entry_id: inserted.id,
          locale: tr.locale,
          title: tr.title,
          summary: tr.summary,
          ai_summary: tr.aiSummary,
          content_md: tr.contentMd,
          rendered_html: tr.renderedHtml,
          toc_json: tr.tocJson,
          features_json: tr.featuresJson,
          render_version: tr.renderVersion,
          render_mode: tr.renderMode,
          plain_text: tr.plainText,
          sort_order: tr.sortOrder,
          updated_at: nowIso,
        }),
      );
      compileTasks.push({
        type: "entries:compile-translation",
        data: { entryId: inserted.id, locale: tr.locale },
      });
    }
    childStmts.push(
      ...prepareSyncTagsStatements(db, inserted.id, f.tagNames, { replace: false, nowIso }),
      ...prepareSyncEntryFtsStatements(
        d1,
        inserted.id,
        f.status,
        f.translations.map((tr) => ({
          locale: tr.locale,
          title: tr.title,
          summary: tr.summary,
          plainText: tr.plainText,
        })),
        { skipDelete: true },
      ),
    );
  }

  const preIdsList = [...preExistingEntryIds];
  let existingCommentsReadIdx = -1;
  let existingCommentsChunkCount = 0;
  if (includeComments && archive.comments.length > 0 && preIdsList.length > 0) {
    existingCommentsReadIdx = childStmts.length;
    for (const chunk of chunkArray(preIdsList, IN_QUERY_CHUNK_SIZE)) {
      childStmts.push(
        db
          .prepare(
            `SELECT id, entry_id, user_id, guest_name, content, created_at FROM comments WHERE entry_id IN (${chunk.map(() => "?").join(", ")})`,
          )
          .bind(...chunk),
      );
      existingCommentsChunkCount += 1;
    }
  }

  const hasCommentsToProcess = includeComments && archive.comments.length > 0;
  const hasAnyImportedRoot =
    stats.importedEntries > 0 ||
    stats.importedMoments > 0 ||
    stats.importedFriends > 0 ||
    (stats.importedMedia ?? 0) > 0;
  if (!hasCommentsToProcess && hasAnyImportedRoot) {
    childStmts.push(prepareCacheEpochBumpStatement(db, nowIso));
  }

  const childResults = await batchStatements(db, childStmts, BATCH_CHUNK_SIZE);

  if (hasCommentsToProcess) {
    const existingCommentRowsList: Array<
      Array<{
        id: number;
        entry_id: number;
        user_id: number | null;
        guest_name: string;
        content: string;
        created_at: string;
      }>
    > = [];
    if (existingCommentsReadIdx >= 0) {
      for (let k = 0; k < existingCommentsChunkCount; k += 1) {
        existingCommentRowsList.push(
          (childResults[existingCommentsReadIdx + k]?.results ?? []) as Array<{
            id: number;
            entry_id: number;
            user_id: number | null;
            guest_name: string;
            content: string;
            created_at: string;
          }>,
        );
      }
    }
    await importArchiveComments({
      db,
      archive,
      allUsers,
      existingCommentRowsList,
      feedIdToEntryId,
      existingEntryIdBySlug,
      nowIso,
      stats,
    });
  }

  if (compileTasks.length > 0) {
    await enqueueTaskBatch(env, compileTasks);
  }
}
