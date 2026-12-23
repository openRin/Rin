import { fetchSiteContextFast } from "@openrin/blog-core/fast-reader";
import type { PublicSiteConfig, R2CacheConfig } from "@openrin/contracts";
import type { RinEnv } from "@openrin/server";
import { resolveMirrorBucket } from "@openrin/server/bindings";
import { collectPluginMirrorPaths } from "@openrin/web-host";
import {
  buildCorePaths,
  buildMomentsPaths,
  buildTagPaths,
  entryToLocalizedPaths,
  filterKeyGroups,
  localizedPaths,
  normalizeMirrorPath,
  publicPathToR2Key,
} from "./paths.ts";
import {
  cacheConfigQuery,
  parseCacheConfig,
  readMirrorManifest,
  readMirrorR2CacheConfig,
  resolveMirrorDb,
} from "./storage.ts";
import {
  type MirrorJobPlan,
  type MirrorManifest,
  type MirrorMutationHint,
  PUBLISHED_SQL,
  type PublishedEntryRow,
} from "./types.ts";

export const MIRROR_FULL_ENTRIES_CHUNK_SIZE = 2000;

export interface PreparedMirrorPlan
  extends Pick<
    MirrorJobPlan,
    | "epoch"
    | "pathsToWrite"
    | "keysToDelete"
    | "baseKeys"
    | "prevKeys"
    | "prevHashes"
    | "pluginKeys"
    | "r2Cache"
  > {
  scope: MirrorMutationHint["scope"];
  entryKeys: Record<string, string[]>;
  preloadedSite?: PublicSiteConfig;
}

export function chunkValues<T>(values: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < values.length; i += size) chunks.push(values.slice(i, i + size));
  return chunks;
}

function pathsByKey(paths: readonly string[]) {
  const byKey = new Map<string, string>();
  for (const raw of paths) {
    const path = normalizeMirrorPath(raw);
    if (path) byKey.set(publicPathToR2Key(path), path);
  }
  return byKey;
}

interface TagRow {
  slug: string;
  cnt: number;
}

const entriesSql = `SELECT id, slug, type, listed, published_at, updated_at FROM entries
  WHERE id > ? AND ${PUBLISHED_SQL} ORDER BY id ASC LIMIT ?`;
const tagsSql = `SELECT t.slug, COUNT(*) AS cnt FROM tags t
  CROSS JOIN entry_tags et ON et.tag_id = t.id CROSS JOIN entries e ON e.id = et.entry_id
  WHERE e.type = 'post' AND e.listed = 1 AND ${PUBLISHED_SQL} GROUP BY t.slug`;

async function loadFullRows(
  db: D1Database,
  site: PublicSiteConfig,
  size: number,
  cache?: R2CacheConfig,
) {
  const modules: Record<string, boolean> = { ...site.modules, tags: site.modules.tags !== false };
  // Retry only when an optional plugin table is absent. Keep the remaining reads batched.
  for (;;) {
    try {
      const statements = [db.prepare(entriesSql).bind(0, size)];
      const add = (sql: string) => statements.push(db.prepare(sql)) - 1;
      const tags = modules.tags ? add(tagsSql) : -1;
      const moments = modules.moments ? add("SELECT COUNT(*) AS cnt FROM moments") : -1;
      const categories = modules.categories ? add("SELECT slug FROM categories") : -1;
      if (!cache) statements.push(cacheConfigQuery(db));
      const batch = await db.batch(statements);
      const rows = <T>(index: number) => (batch[index]?.results ?? []) as T[];
      const entries = rows<PublishedEntryRow>(0);
      let lastSize = entries.length;
      while (lastSize === size) {
        const cursor = entries[entries.length - 1]!.id;
        const next = await db.prepare(entriesSql).bind(cursor, size).all<PublishedEntryRow>();
        entries.push(...next.results);
        lastSize = next.results.length;
      }
      return {
        entries,
        modules,
        tags: rows<TagRow>(tags),
        moments: rows<{ cnt: number }>(moments)[0]?.cnt ?? 0,
        categories: rows<{ slug: string }>(categories),
        r2Cache:
          cache ??
          parseCacheConfig(rows<{ value_json: string }>(statements.length - 1)[0]?.value_json),
      };
    } catch (err) {
      const table = /no such table: (?:main\.)?(entry_tags|tags|moments|categories)\b/i.exec(
        String(err),
      )?.[1];
      const name = table === "entry_tags" ? "tags" : table;
      if (!name || !modules[name]) throw err;
      modules[name] = false;
    }
  }
}

function applyTagPlanRows(paths: string[], tags: TagRow[], site: PublicSiteConfig) {
  const { enabledLocales, defaultLocale } = site.i18n;
  for (const { slug, cnt } of tags) {
    paths.push(...buildTagPaths(enabledLocales, defaultLocale, slug, cnt, site.pageSize));
  }
}

async function loadPluginMirrorPaths(env: RinEnv, db: D1Database, site: PublicSiteConfig) {
  try {
    return await collectPluginMirrorPaths(env, db, site);
  } catch (err) {
    console.error("[mirror] Failed to collect plugin paths", err);
    return null;
  }
}

function retainPluginKeys(previous: MirrorManifest["pluginKeys"], paths: string[] | null) {
  if (!previous || paths === null) return previous;
  const current = pathsByKey(paths);
  return filterKeyGroups(previous, (key) => current.has(key));
}

async function planFull(
  env: RinEnv,
  db: D1Database,
  site: PublicSiteConfig,
  previous: MirrorManifest | null,
  size: number,
  cache?: R2CacheConfig,
): Promise<PreparedMirrorPlan> {
  const [rows, pluginPaths] = await Promise.all([
    loadFullRows(db, site, size, cache),
    loadPluginMirrorPaths(env, db, site),
  ]);
  const { enabledLocales, defaultLocale } = site.i18n;
  const { entries, modules } = rows;
  const count = entries.filter((entry) => entry.type === "post" && entry.listed).length;
  const paths = buildCorePaths(enabledLocales, defaultLocale, count, site.pageSize, modules);
  applyTagPlanRows(paths, rows.tags, site);
  if (modules.moments) {
    paths.push(...buildMomentsPaths(enabledLocales, defaultLocale, rows.moments));
  }
  for (const { slug } of rows.categories) {
    paths.push(...localizedPaths(enabledLocales, defaultLocale, [`/categories/${slug}`]));
  }
  const entryKeys: Record<string, string[]> = {};
  for (const entry of entries) {
    const localized = entryToLocalizedPaths(entry, site);
    entryKeys[entry.id] = localized.map(publicPathToR2Key);
    paths.push(...localized);
  }
  const byKey = pathsByKey(paths.concat(pluginPaths ?? []));
  const baseKeys =
    pluginPaths === null ? [...new Set(Object.values(previous?.pluginKeys ?? {}).flat())] : [];
  const active = new Set([...byKey.keys(), ...baseKeys]);
  const prevKeys = previous?.keys ?? [];
  const keysToDelete = [...new Set(prevKeys.filter((key) => !active.has(key)))];
  const prevHashes = previous?.hashes;
  if (prevHashes) {
    for (const key of Object.keys(prevHashes)) if (!active.has(key)) delete prevHashes[key];
  }
  return {
    scope: "full",
    epoch: site.cacheEpoch,
    preloadedSite: site,
    r2Cache: rows.r2Cache,
    pathsToWrite: [...byKey.values()],
    baseKeys,
    keysToDelete,
    prevKeys,
    prevHashes,
    entryKeys,
    pluginKeys: retainPluginKeys(previous?.pluginKeys, pluginPaths),
  };
}

export async function prepareMirrorPlan(
  env: RinEnv,
  hint: MirrorMutationHint,
  d1Bookmark?: string,
  options?: { entriesChunkSize?: number },
): Promise<PreparedMirrorPlan | null> {
  const mirror = resolveMirrorBucket(env);
  if (!mirror) return null;
  const db = resolveMirrorDb(env, d1Bookmark);
  const deps = hint.scope === "deps" && !hint.structuralTables?.length;
  const [previous, site, r2Cache] = await Promise.all([
    readMirrorManifest(mirror.bucket),
    fetchSiteContextFast(db),
    deps ? readMirrorR2CacheConfig(db) : undefined,
  ]);
  if (deps) {
    if (previous) {
      const paths = pathsByKey(hint.paths ?? []);
      if (!paths.size) return null;
      return {
        scope: "deps",
        epoch: site.cacheEpoch,
        preloadedSite: site,
        r2Cache,
        pathsToWrite: [...paths.values()],
        baseKeys: previous.keys,
        keysToDelete: [],
        prevHashes: previous.hashes,
        pluginKeys: previous.pluginKeys,
        entryKeys: previous.entryKeys ?? {},
      };
    }
    if (!site.initialized) return null;
  }
  if (hint.scope !== "full" && !site.initialized) return null;
  const size = Math.max(1, Math.trunc(options?.entriesChunkSize ?? MIRROR_FULL_ENTRIES_CHUNK_SIZE));
  return planFull(env, db, site, previous, size, r2Cache);
}
