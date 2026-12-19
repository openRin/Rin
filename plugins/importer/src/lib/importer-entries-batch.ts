import { prepareSyncEntryFtsStatements, prepareSyncTagsStatements } from "@openrin/blog-core";
import type { EntryStatus, EntryType, ImportResultDTO } from "@openrin/blog-core/contracts";
import type { SupportedLocale } from "@openrin/contracts";
import { prepareCacheEpochBumpStatement } from "@openrin/core";
import { findOne, insertRow, prepInsert, type RinDatabase, type TableRow } from "@openrin/db";
import { extractPlainText } from "@openrin/markdown/text";
import type { ServerEnv } from "@openrin/server";
import { enqueueTask, enqueueTaskBatch, requireTaskQueue } from "@openrin/server/task-queue";

const CHUNK_SIZE = 50;
const DEFAULT_FEATURES_JSON = JSON.stringify({
  hasCode: false,
  hasMath: false,
  hasMermaid: false,
  hasImages: false,
});

export interface PreparedImportEntry {
  label: string;
  locale: SupportedLocale;
  slug: string;
  title: string;
  summary: string;
  contentMd: string;
  rawHtml?: string;
  type: EntryType;
  status: EntryStatus;
  publishedAt: string | null;
  coverImage: string | null;
  tags: string[];
}

export async function insertImportedEntry(params: {
  db: RinDatabase;
  d1: D1Database;
  env: ServerEnv["Bindings"];
  authorId: number;
  locale: SupportedLocale;
  slug: string;
  title: string;
  summary: string;
  contentMd: string;
  rawHtml?: string;
  type: EntryType;
  status: EntryStatus;
  publishedAt: string | null;
  coverImage: string | null;
  tags: string[];
}): Promise<"imported" | "skipped"> {
  const existing = await findOne(params.db, "entries", { slug: params.slug });
  if (existing) {
    return "skipped";
  }

  requireTaskQueue(params.env);
  const nowIso = new Date().toISOString();
  const plainText = extractPlainText(params.rawHtml || params.contentMd);

  const entryRow = await insertRow(params.db, "entries", {
    slug: params.slug,
    type: params.type,
    status: params.status,
    author_id: params.authorId,
    cover_image: params.coverImage,
    pinned: 0,
    listed: 1,
    published_at:
      params.status === "published" ? (params.publishedAt ?? nowIso) : params.publishedAt,
    created_at: params.publishedAt ?? nowIso,
    updated_at: nowIso,
  });

  await params.db.batch([
    prepInsert(params.db, "entry_translations", {
      entry_id: entryRow.id,
      locale: params.locale,
      title: params.title,
      summary: params.summary || plainText.slice(0, 160),
      ai_summary: null,
      content_md: params.contentMd,
      rendered_html: params.rawHtml ?? "",
      toc_json: "[]",
      features_json: DEFAULT_FEATURES_JSON,
      render_version: 0,
      render_mode: "edge-fallback",
      plain_text: "",
      updated_at: nowIso,
    }),
    ...prepareSyncTagsStatements(params.db, entryRow.id, params.tags, { replace: false, nowIso }),
    ...prepareSyncEntryFtsStatements(
      params.d1,
      entryRow.id,
      params.status,
      [
        {
          locale: params.locale,
          title: params.title,
          summary: params.summary,
          plainText,
        },
      ],
      { skipDelete: true },
    ),
  ]);

  await enqueueTask(params.env, {
    type: "entries:compile-translation",
    data: {
      entryId: entryRow.id,
      locale: params.locale,
      ...(params.rawHtml ? { useStoredHtml: true } : {}),
    },
  });

  return "imported";
}

export async function batchInsertPreparedEntries(params: {
  db: RinDatabase;
  d1: D1Database;
  env: ServerEnv["Bindings"];
  authorId: number;
  items: PreparedImportEntry[];
  stats: ImportResultDTO;
  existingSlugs: Set<string>;
}): Promise<void> {
  const { db, d1, env, authorId, items, stats, existingSlugs } = params;
  const toInsert: PreparedImportEntry[] = [];

  for (const item of items) {
    if (existingSlugs.has(item.slug)) {
      stats.skipped += 1;
      continue;
    }
    existingSlugs.add(item.slug);
    toInsert.push(item);
  }

  if (toInsert.length === 0) return;

  requireTaskQueue(env);
  const nowIso = new Date().toISOString();
  const compileTasks: Array<{ type: string; data: Record<string, unknown> }> = [];

  for (let start = 0; start < toInsert.length; start += CHUNK_SIZE) {
    const chunkItems = toInsert.slice(start, start + CHUNK_SIZE);
    const isLastChunk = start + CHUNK_SIZE >= toInsert.length;

    const entryResults = await db.batch(
      chunkItems.map((item) =>
        prepInsert(
          db,
          "entries",
          {
            slug: item.slug,
            type: item.type,
            status: item.status,
            author_id: authorId,
            cover_image: item.coverImage,
            pinned: 0,
            listed: 1,
            published_at:
              item.status === "published" ? (item.publishedAt ?? nowIso) : item.publishedAt,
            created_at: item.publishedAt ?? nowIso,
            updated_at: nowIso,
          },
          { returning: true },
        ),
      ),
    );

    const childStmts: D1PreparedStatement[] = [];
    for (let j = 0; j < chunkItems.length; j += 1) {
      const item = chunkItems[j]!;
      const inserted = entryResults[j]?.results?.[0] as TableRow<"entries"> | undefined;
      if (!inserted) continue;
      const plainText = extractPlainText(item.rawHtml || item.contentMd);

      childStmts.push(
        prepInsert(db, "entry_translations", {
          entry_id: inserted.id,
          locale: item.locale,
          title: item.title,
          summary: item.summary || plainText.slice(0, 160),
          ai_summary: null,
          content_md: item.contentMd,
          rendered_html: item.rawHtml ?? "",
          toc_json: "[]",
          features_json: DEFAULT_FEATURES_JSON,
          render_version: 0,
          render_mode: "edge-fallback",
          plain_text: "",
          updated_at: nowIso,
        }),
        ...prepareSyncTagsStatements(db, inserted.id, item.tags, { replace: false, nowIso }),
        ...prepareSyncEntryFtsStatements(
          d1,
          inserted.id,
          item.status,
          [
            {
              locale: item.locale,
              title: item.title,
              summary: item.summary,
              plainText,
            },
          ],
          { skipDelete: true },
        ),
      );
      compileTasks.push({
        type: "entries:compile-translation",
        data: {
          entryId: inserted.id,
          locale: item.locale,
          ...(item.rawHtml ? { useStoredHtml: true } : {}),
        },
      });
      stats.importedEntries += 1;
    }

    if (isLastChunk && stats.importedEntries > 0) {
      childStmts.push(prepareCacheEpochBumpStatement(db, nowIso));
    }
    if (childStmts.length > 0) {
      await db.batch(childStmts);
    }
  }

  await enqueueTaskBatch(env, compileTasks);
}
