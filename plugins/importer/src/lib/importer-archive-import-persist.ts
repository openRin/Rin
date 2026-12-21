import type { ImportResultDTO } from "@openrin/blog-core/contracts";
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
import { enqueueTaskBatch, requireTaskQueue } from "@openrin/server/task-queue";
import type { RinArchiveData } from "./archive.ts";
import type { PreparedArchiveFeed } from "./importer-archive-import-content.ts";
import { importArchiveComments } from "./importer-archive-import-social.ts";
import { BATCH_CHUNK_SIZE, IN_QUERY_CHUNK_SIZE } from "./importer-archive-utils.ts";
import { buildImportedEntryChildStatements } from "./importer-entries-batch.ts";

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
}): Promise<{ hasPublicChange: boolean }> {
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
  let insertedApprovedFriends = 0;
  for (let i = 0; i < friendStmts.length; i += 1) {
    const insertedFriend = rootResults[feedInsertOffset + feedsToInsert.length + i]?.results?.[0] as
      | { status?: string }
      | undefined;
    if (insertedFriend?.status === "approved") {
      insertedApprovedFriends += 1;
    }
  }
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
  let insertedPublishedEntries = 0;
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
    if (f.status === "published") insertedPublishedEntries += 1;

    childStmts.push(
      ...buildImportedEntryChildStatements({
        db,
        d1,
        entryId: inserted.id,
        status: f.status,
        tags: f.tagNames,
        nowIso,
        translations: f.translations,
      }),
    );
    for (const tr of f.translations) {
      compileTasks.push({
        type: "entries:compile-translation",
        data: { entryId: inserted.id, locale: tr.locale },
      });
    }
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
            `SELECT c.id, c.entry_id, c.user_id, c.guest_name, c.content, c.created_at, u.display_name AS user_display_name FROM comments c LEFT JOIN users u ON u.id = c.user_id WHERE c.entry_id IN (${chunk.map(() => "?").join(", ")})`,
          )
          .bind(...chunk),
      );
      existingCommentsChunkCount += 1;
    }
  }

  const hasCommentsToProcess = includeComments && archive.comments.length > 0;
  const hasPriorPublicChange =
    insertedPublishedEntries > 0 || stats.importedMoments > 0 || insertedApprovedFriends > 0;
  if (!hasCommentsToProcess && hasPriorPublicChange) {
    childStmts.push(prepareCacheEpochBumpStatement(db, nowIso));
  }

  const childResults = await batchStatements(db, childStmts, BATCH_CHUNK_SIZE);

  let hasPublicChange = hasPriorPublicChange;
  if (hasCommentsToProcess) {
    const existingCommentRowsList: Array<
      Array<{
        id: number;
        entry_id: number;
        user_id: number | null;
        guest_name: string;
        content: string;
        created_at: string;
        user_display_name?: string | null;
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
            user_display_name?: string | null;
          }>,
        );
      }
    }
    const commentRes = await importArchiveComments({
      db,
      archive,
      allUsers,
      existingCommentRowsList,
      feedIdToEntryId,
      existingEntryIdBySlug,
      nowIso,
      stats,
      hasPriorPublicChange,
    });
    hasPublicChange = commentRes.hasPublicChange;
  }

  if (compileTasks.length > 0) {
    await enqueueTaskBatch(env, compileTasks);
  }
  return { hasPublicChange };
}
