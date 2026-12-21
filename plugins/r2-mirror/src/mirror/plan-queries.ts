import { isMissingTableError } from "@openrin/blog-core/fast-reader";
import type { PublicSiteConfig } from "@openrin/contracts";
import type { RinEnv } from "@openrin/server";
import { buildTagPaths, publicPathToR2Key } from "./paths.ts";
import { type MirrorMutationHint, PUBLISHED_SQL, type PublishedEntryRow } from "./types.ts";

export const MIRROR_FULL_ENTRIES_CHUNK_SIZE = 2000;
export const MIRROR_FULL_ENTRY_TAGS_CHUNK_SIZE = 4000;

export interface EntryTagRow {
  entry_id: number;
  tag_id: number;
  slug: string;
}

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

export async function fetchRemainingEntryTags(
  db: D1Database,
  firstPage: readonly EntryTagRow[],
  chunkSize = MIRROR_FULL_ENTRY_TAGS_CHUNK_SIZE,
): Promise<EntryTagRow[]> {
  if (firstPage.length < chunkSize) return [...firstPage];
  const rows: EntryTagRow[] = [...firstPage];
  let last = firstPage[firstPage.length - 1]!;
  while (true) {
    const pageRes = await db
      .prepare(
        `SELECT et.entry_id, et.tag_id, tg.slug FROM entry_tags et INNER JOIN tags tg ON tg.id = et.tag_id INNER JOIN entries e ON e.id = et.entry_id WHERE (et.entry_id > ? OR (et.entry_id = ? AND et.tag_id > ?)) AND e.type = 'post' AND e.listed = 1 AND e.${PUBLISHED_SQL} ORDER BY et.entry_id ASC, et.tag_id ASC LIMIT ?`,
      )
      .bind(last.entry_id, last.entry_id, last.tag_id, chunkSize)
      .all<EntryTagRow>();
    const page = (pageRes.results ?? []) as EntryTagRow[];
    if (page.length === 0) break;
    for (const row of page) rows.push(row);
    if (page.length < chunkSize) break;
    last = page[page.length - 1]!;
  }
  return rows;
}

export function buildEntryTagsMap(
  rows: ReadonlyArray<{ entry_id?: unknown; slug?: unknown }>,
): Record<string, string[]> {
  const entryTags: Record<string, string[]> = {};
  for (const row of rows) {
    if (typeof row.entry_id !== "number" || typeof row.slug !== "string" || !row.slug) continue;
    const key = String(row.entry_id);
    let list = entryTags[key];
    if (!list) {
      list = [];
      entryTags[key] = list;
    }
    if (!list.includes(row.slug)) list.push(row.slug);
  }
  return entryTags;
}

export function sameStringSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length === 0 && b.length === 0) return true;
  const setA = new Set(a);
  const setB = new Set(b);
  if (setA.size !== setB.size) return false;
  for (const item of setA) {
    if (!setB.has(item)) return false;
  }
  return true;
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

export function chunkValues<T>(items: readonly T[], size = 80): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

export function chunkIds(ids: readonly number[], size = 80): number[][] {
  return chunkValues(ids, size);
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

export function tagMirrorKeyRegex(slug: string): RegExp {
  const escaped = slug.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(
    `^(?:[a-z]{2}(?:-[a-z]{2})?\\/)?tags\\/${escaped}(?:\\/page\\/\\d+)?\\/index\\.html$`,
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
    const count = Number(row.cnt ?? 1);
    const tagPaths =
      count > 0 ? buildTagPaths(locales, defaultLocale, row.slug, count, pageSize) : [];
    for (const p of tagPaths) pathsToWrite.add(p);
    if (manifestKeys && keysToDelete) {
      const plannedKeys = new Set(tagPaths.map(publicPathToR2Key));
      const re = tagMirrorKeyRegex(row.slug);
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

export async function loadPluginMirrorPaths(
  env: RinEnv,
  db: D1Database,
  site: PublicSiteConfig,
  pluginId?: string,
): Promise<string[] | null> {
  try {
    const webHost = (await import("@openrin/web-host")) as {
      collectPluginMirrorPaths?: (
        env: RinEnv,
        db: D1Database,
        site: PublicSiteConfig,
        options?: { pluginId?: string },
      ) => Promise<string[]>;
    };
    if (typeof webHost.collectPluginMirrorPaths !== "function") return [];
    const result = pluginId
      ? await webHost.collectPluginMirrorPaths(env, db, site, { pluginId })
      : await webHost.collectPluginMirrorPaths(env, db, site);
    return Array.isArray(result)
      ? result.filter((p): p is string => typeof p === "string" && p.startsWith("/"))
      : [];
  } catch (err) {
    console.error(
      `[r2-mirror] Failed to load plugin mirror paths${pluginId ? ` for ${pluginId}` : ""}:`,
      err,
    );
    return null;
  }
}

export function retainPluginKeys(
  prevPluginKeys: Readonly<Record<string, string[]>> | undefined,
  activeKeys: ReadonlySet<string>,
): Record<string, string[]> | undefined {
  if (!prevPluginKeys) return undefined;
  let retained: Record<string, string[]> | undefined;
  for (const [id, keys] of Object.entries(prevPluginKeys)) {
    const live = keys.filter((k) => activeKeys.has(k));
    if (live.length > 0) {
      if (!retained) retained = {};
      retained[id] = live;
    }
  }
  return retained;
}
