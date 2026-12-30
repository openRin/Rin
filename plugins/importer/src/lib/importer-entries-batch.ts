import {
  captureEntryWrites,
  prepareSyncEntryFtsStatements,
  prepareSyncTagsStatements,
  runEntryWriteWithSchemaFallback,
  type WriteProvenanceLike,
} from "@openrin/blog-core";
import type { EntryStatus, EntryType, ImportResultDTO } from "@openrin/blog-core/contracts";
import type { SupportedLocale } from "@openrin/contracts";
import { prepareCacheEpochBumpStatement } from "@openrin/core";
import { batchStatements, prepInsert, type RinDatabase, type TableRow } from "@openrin/db";
import { extractPlainText } from "@openrin/markdown/text";
import type { ServerEnv } from "@openrin/server";
import { enqueueTaskBatch, requireTaskQueue } from "@openrin/server/task-queue";

const CHUNK_SIZE = 50;
export const DEFAULT_FEATURES_JSON = JSON.stringify({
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

export interface ImportedTranslationRecord {
  locale: string;
  title: string;
  summary: string;
  aiSummary?: string | null;
  contentMd: string;
  renderedHtml: string;
  tocJson?: string;
  featuresJson?: string;
  renderVersion?: number;
  renderMode?: string;
  plainText: string;
  sortOrder?: number;
}

function isMissingFtsError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /(?:no such table:\s*(?:main\.)?entries_fts|no such module:\s*fts5)/i.test(msg);
}

export function buildImportedEntryFtsStatements(params: {
  d1: D1Database;
  entryId: number;
  status: EntryStatus;
  translations: ImportedTranslationRecord[];
}): D1PreparedStatement[] {
  const { d1, entryId, status, translations } = params;
  if (status !== "published") return [];
  return prepareSyncEntryFtsStatements(
    d1,
    entryId,
    status,
    translations.map((tr) => ({
      locale: tr.locale,
      title: tr.title,
      summary: tr.summary,
      plainText: tr.plainText,
    })),
    { skipDelete: true },
  );
}

export async function runGuardedFtsStatements(
  db: RinDatabase,
  stmts: D1PreparedStatement[],
): Promise<void> {
  if (stmts.length === 0) return;
  try {
    await batchStatements(db, stmts, 50);
  } catch (err) {
    if (!isMissingFtsError(err)) {
      throw err;
    }
  }
}

export function buildImportedEntryChildStatements(params: {
  db: RinDatabase;
  d1: D1Database;
  entryId: number;
  status: EntryStatus;
  translations: ImportedTranslationRecord[];
  tags: string[];
  nowIso: string;
}): D1PreparedStatement[] {
  const { db, entryId, translations, tags, nowIso } = params;
  const stmts: D1PreparedStatement[] = [];
  for (const tr of translations) {
    stmts.push(
      prepInsert(db, "entry_translations", {
        entry_id: entryId,
        locale: tr.locale,
        title: tr.title,
        summary: tr.summary,
        ai_summary: tr.aiSummary ?? null,
        content_md: tr.contentMd,
        rendered_html: tr.renderedHtml,
        toc_json: tr.tocJson ?? "[]",
        features_json: tr.featuresJson ?? DEFAULT_FEATURES_JSON,
        render_version: tr.renderVersion ?? 0,
        render_mode: tr.renderMode ?? "edge-fallback",
        plain_text: "",
        ...(tr.sortOrder !== undefined ? { sort_order: tr.sortOrder } : {}),
        updated_at: nowIso,
      }),
    );
  }
  stmts.push(...prepareSyncTagsStatements(db, entryId, tags, { replace: false, nowIso }));
  return stmts;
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
  const stats: ImportResultDTO = {
    importedEntries: 0,
    importedMoments: 0,
    importedFriends: 0,
    importedComments: 0,
    skipped: 0,
    errors: [],
  };
  await batchInsertPreparedEntries({
    db: params.db,
    d1: params.d1,
    env: params.env,
    authorId: params.authorId,
    items: [{ ...params, label: params.slug }],
    stats,
    existingSlugs: new Set(),
  });
  return stats.importedEntries > 0 ? "imported" : "skipped";
}

export async function batchInsertPreparedEntries(params: {
  db: RinDatabase;
  d1: D1Database;
  env: ServerEnv["Bindings"];
  authorId: number;
  items: PreparedImportEntry[];
  stats: ImportResultDTO;
  existingSlugs: Set<string>;
  entryIdBySlug?: Map<string, number>;
  bumpCacheEpochOnPublic?: boolean;
  onPublicChange?: () => void;
  writeProvenance?: WriteProvenanceLike;
}): Promise<{ publicChanged: boolean }> {
  const {
    db,
    d1,
    env,
    authorId,
    items,
    stats,
    existingSlugs,
    entryIdBySlug,
    bumpCacheEpochOnPublic = true,
    onPublicChange,
    writeProvenance,
  } = params;
  const toInsert: PreparedImportEntry[] = [];

  for (const item of items) {
    if (existingSlugs.has(item.slug)) {
      stats.skipped += 1;
      continue;
    }
    existingSlugs.add(item.slug);
    toInsert.push(item);
  }

  if (toInsert.length === 0) return { publicChanged: false };

  requireTaskQueue(env);
  const nowIso = new Date().toISOString();
  const compileTasks: Array<{ type: string; data: Record<string, unknown> }> = [];
  let importedPublishedEntries = 0;
  const affectedIds: number[] = [];
  const visibleIds: number[] = [];
  const listedIds: number[] = [];
  const finishWrites = captureEntryWrites(writeProvenance);

  try {
    for (let start = 0; start < toInsert.length; start += CHUNK_SIZE) {
      const chunkItems = toInsert.slice(start, start + CHUNK_SIZE);
      const isLastChunk = start + CHUNK_SIZE >= toInsert.length;

      const entryResults = await runEntryWriteWithSchemaFallback(d1, () =>
        db.batch(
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
        ),
      );

      const childStmts: D1PreparedStatement[] = [];
      const ftsStmts: D1PreparedStatement[] = [];
      for (let j = 0; j < chunkItems.length; j += 1) {
        const item = chunkItems[j]!;
        const inserted = entryResults[j]?.results?.[0] as TableRow<"entries"> | undefined;
        if (!inserted) continue;
        entryIdBySlug?.set(item.slug, inserted.id);
        affectedIds.push(inserted.id);
        if (item.status === "published") {
          visibleIds.push(inserted.id);
          listedIds.push(inserted.id);
        }
        const plainText = extractPlainText(item.rawHtml || item.contentMd);
        const translations: ImportedTranslationRecord[] = [
          {
            locale: item.locale,
            title: item.title,
            summary: item.summary || plainText.slice(0, 160),
            contentMd: item.contentMd,
            renderedHtml: item.rawHtml ?? "",
            plainText,
          },
        ];
        childStmts.push(
          ...buildImportedEntryChildStatements({
            db,
            d1,
            entryId: inserted.id,
            status: item.status,
            tags: item.tags,
            nowIso,
            translations,
          }),
        );
        if (item.status === "published") {
          ftsStmts.push(
            ...buildImportedEntryFtsStatements({
              d1,
              entryId: inserted.id,
              status: item.status,
              translations,
            }),
          );
        }
        compileTasks.push({
          type: "entries:compile-translation",
          data: {
            entryId: inserted.id,
            locale: item.locale,
            ...(item.rawHtml ? { useStoredHtml: true } : {}),
          },
        });
        stats.importedEntries += 1;
        if (item.status === "published") {
          importedPublishedEntries += 1;
        }
      }

      if (isLastChunk && importedPublishedEntries > 0 && bumpCacheEpochOnPublic) {
        childStmts.push(prepareCacheEpochBumpStatement(db, nowIso));
        onPublicChange?.();
      }
      if (childStmts.length > 0) {
        await batchStatements(db, childStmts, 50);
      }
      if (ftsStmts.length > 0) {
        await runGuardedFtsStatements(db, ftsStmts);
      }
    }
  } finally {
    finishWrites(affectedIds, visibleIds, listedIds);
  }

  await enqueueTaskBatch(env, compileTasks);
  return { publicChanged: importedPublishedEntries > 0 };
}
