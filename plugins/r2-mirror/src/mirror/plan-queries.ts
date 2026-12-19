import { isMissingTableError } from "@openrin/blog-core/fast-reader";
import { buildTagPaths, publicPathToR2Key } from "./paths.ts";
import { type MirrorMutationHint, PUBLISHED_SQL, type PublishedEntryRow } from "./types.ts";

export const MIRROR_FULL_ENTRIES_CHUNK_SIZE = 2000;

export async function fetchRemainingPublishedEntries(
  db: D1Database,
  firstPage: readonly PublishedEntryRow[],
  chunkSize = MIRROR_FULL_ENTRIES_CHUNK_SIZE,
): Promise<PublishedEntryRow[]> {
  if (firstPage.length < chunkSize) return [...firstPage];
  const entries: PublishedEntryRow[] = [...firstPage];
  let lastId = firstPage[firstPage.length - 1]!.id;
  while (true) {
    const pageRes = await db
      .prepare(
        `SELECT id, slug, type, listed, published_at, updated_at FROM entries WHERE id > ? AND type IN ('post', 'page') AND ${PUBLISHED_SQL} ORDER BY id ASC LIMIT ?`,
      )
      .bind(lastId, chunkSize)
      .all<PublishedEntryRow>();
    const page = (pageRes.results ?? []) as PublishedEntryRow[];
    if (page.length === 0) break;
    for (const row of page) entries.push(row);
    if (page.length < chunkSize) break;
    lastId = page[page.length - 1]!.id;
  }
  return entries;
}

export function collectHintEntryIds(hint: MirrorMutationHint): number[] {
  const raw = hint.entryIds?.length ? hint.entryIds : hint.entryId ? [hint.entryId] : [];
  const seen = new Set<number>();
  const ids: number[] = [];
  for (const id of raw) {
    if (Number.isSafeInteger(id) && id > 0 && !seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }
  return ids;
}

export function chunkIds(ids: readonly number[], size = 80): number[][] {
  const chunks: number[][] = [];
  for (let i = 0; i < ids.length; i += size) {
    chunks.push(ids.slice(i, i + size));
  }
  return chunks;
}

export const MOMENTS_MIRROR_KEY_RE =
  /^(?:[a-z]{2}(?:-[a-z]{2})?\/)?moments(?:\/page\/\d+)?\/index\.html$/i;

export function tagPageKeyRegex(slug: string): RegExp {
  const escaped = slug.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(
    `^(?:[a-z]{2}(?:-[a-z]{2})?\\/)?tags\\/${escaped}\\/page\\/\\d+\\/index\\.html$`,
    "i",
  );
}

export function applyTagPlanRows(params: {
  rows: ReadonlyArray<{ slug: string; cnt?: number }>;
  locales: readonly string[];
  defaultLocale: string;
  pageSize: number;
  pathsToWrite: Set<string>;
  manifestKeys?: readonly string[];
  keysToDelete?: Set<string>;
}): void {
  const { rows, locales, defaultLocale, pageSize, pathsToWrite, manifestKeys, keysToDelete } =
    params;
  for (const row of rows) {
    const tagPaths = buildTagPaths(
      locales,
      defaultLocale,
      row.slug,
      Number(row.cnt ?? 1),
      pageSize,
    );
    for (const p of tagPaths) pathsToWrite.add(p);
    if (manifestKeys && keysToDelete) {
      const plannedKeys = new Set(tagPaths.map(publicPathToR2Key));
      const re = tagPageKeyRegex(row.slug);
      for (const existingKey of manifestKeys) {
        if (re.test(existingKey) && !plannedKeys.has(existingKey)) {
          keysToDelete.add(existingKey);
        }
      }
    }
  }
}

export async function loadCategorySlugs(db: D1Database): Promise<string[]> {
  try {
    const res = await db.prepare("SELECT slug FROM categories").all<{ slug: string }>();
    return (res.results ?? []).map((r) => r.slug).filter(Boolean);
  } catch (err) {
    if (isMissingTableError(err)) return [];
    throw err;
  }
}

export async function loadMomentsCount(db: D1Database): Promise<number> {
  try {
    const row = await db.prepare("SELECT COUNT(*) AS cnt FROM moments").first<{ cnt?: number }>();
    return Number(row?.cnt ?? 0);
  } catch (err) {
    if (isMissingTableError(err)) return 0;
    throw err;
  }
}
