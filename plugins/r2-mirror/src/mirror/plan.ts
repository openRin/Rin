import { getPostPermalinkFormatFromSite } from "@openrin/blog-core/contracts";
import { fetchSiteContextFast, isMissingTableError } from "@openrin/blog-core/fast-reader";
import * as contracts from "@openrin/contracts";
import { SETTING_KEYS } from "@openrin/core";
import { buildLocalizedPath } from "@openrin/i18n/routing";
import { type RinEnv, resolveMirrorBucket } from "@openrin/server";
import { safeJsonParse } from "@openrin/server/utils";
import * as routes from "./paths.ts";
import * as queries from "./plan-queries.ts";
import { readMirrorManifest, readMirrorR2CacheConfig, resolveMirrorDb } from "./storage.ts";
import {
  type MirrorManifest,
  type MirrorMutationHint,
  PUBLISHED_SQL,
  type PublishedEntryRow,
} from "./types.ts";

export { MIRROR_FULL_ENTRIES_CHUNK_SIZE } from "./plan-queries.ts";

export interface PreparedMirrorPlan extends Omit<MirrorManifest, "keys" | "hashes"> {
  scope: string;
  pathsToWrite: string[];
  keysToDelete: string[];
  baseKeys: string[];
  prevKeys?: string[];
  prevHashes?: Record<string, string>;
  preloadedSite?: contracts.PublicSiteConfig;
  r2Cache?: contracts.R2CacheConfig;
}

type ChunkOptions = { entriesChunkSize?: number; entryTagsChunkSize?: number };
type CacheRow = { value_json?: string };
type TagCount = { slug: string; cnt?: number };
type Entry = Omit<PublishedEntryRow, "listed">;

function cacheStatement(db: D1Database) {
  return db
    .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
    .bind(SETTING_KEYS.R2_CACHE_CONFIG);
}

function parseCache(row?: CacheRow | null) {
  return contracts.normalizeR2CacheConfig(safeJsonParse<unknown>(row?.value_json, null));
}

interface BatchRows {
  cache?: CacheRow[];
  published?: PublishedEntryRow[];
  entries?: Entry[];
  posts?: { cnt: number }[];
  moments?: { cnt: number }[];
  categories?: { slug: string }[];
  tags?: TagCount[];
  allTags?: queries.EntryTagRow[];
  entryTags?: Pick<queries.EntryTagRow, "entry_id" | "slug">[];
  previousTags?: TagCount[];
}

type Statements = Partial<Record<keyof BatchRows, D1PreparedStatement[]>>;

// Keep chunks grouped by query so dropping an optional table never shifts another result.
async function runBatch(db: D1Database, groups: Statements) {
  while (true) {
    try {
      const results = await db.batch(Object.values(groups).flat());
      const rows: Record<string, unknown[]> = {};
      let offset = 0;
      for (const [name, group] of Object.entries(groups)) {
        const pages = results.slice(offset, offset + group.length);
        rows[name] = pages.length === 1 ? pages[0]!.results : pages.flatMap((page) => page.results);
        offset += group.length;
      }
      return rows as BatchRows;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const table = /no such table: (\w+)/.exec(message.toLowerCase())?.[1];
      if (table === "moments" && groups.moments) delete groups.moments;
      else if (table === "categories" && groups.categories) delete groups.categories;
      else if ((table === "tags" || table === "entry_tags") && groups.tags) {
        delete groups.tags;
        delete groups.allTags;
        delete groups.entryTags;
        delete groups.previousTags;
      } else throw error;
    }
  }
}

function createPlan(
  db: D1Database,
  site: contracts.PublicSiteConfig,
  scope: string,
  previous: MirrorManifest | null,
) {
  const { enabledLocales: locales, defaultLocale } = site.i18n;
  const format = getPostPermalinkFormatFromSite(site);
  const pathsToWrite = new Set<string>();
  const manifest = scope === "full" ? null : previous;
  return {
    db,
    site,
    scope,
    previous,
    locales,
    defaultLocale,
    pageSize: site.pageSize,
    pathsToWrite,
    keysToDelete: new Set<string>(),
    entryKeys: manifest?.entryKeys ?? {},
    entryTags: manifest?.entryTags ?? {},
    pluginKeys: manifest?.pluginKeys ?? {},
    localized: (path: string) =>
      locales.map((locale) => buildLocalizedPath(path, locale, defaultLocale)),
    entryPaths: (entry: Entry, languages = locales) =>
      routes.entryToLocalizedPaths(entry, languages, defaultLocale, format),
    corePaths: (posts: number) =>
      routes.buildCorePaths(locales, defaultLocale, posts, site.pageSize, site.modules),
    addPaths(paths: string[]) {
      for (const path of paths) pathsToWrite.add(path);
    },
  };
}

type Plan = ReturnType<typeof createPlan>;

// Remove deleted keys from baseKeys and prevHashes across both full and incremental plans.
function pruneDeleted(previous: MirrorManifest, deleted: Set<string>) {
  const keys = new Set(previous.keys);
  for (const key of deleted) {
    keys.delete(key);
    if (previous.hashes) delete previous.hashes[key];
  }
  return [...keys];
}

function result(plan: Plan, r2Cache: contracts.R2CacheConfig): PreparedMirrorPlan {
  const { scope, site, previous, keysToDelete, entryKeys, entryTags, pluginKeys } = plan;
  const full = scope === "full";
  const deps = scope === "deps" ? previous : null;
  let baseKeys: string[] = [];
  if (deps) baseKeys = deps.keys;
  else if (previous) {
    const remainingKeys = pruneDeleted(previous, keysToDelete);
    baseKeys = full ? [] : remainingKeys;
  }
  return {
    scope,
    epoch: site.cacheEpoch,
    preloadedSite: site,
    r2Cache,
    pathsToWrite: [...plan.pathsToWrite],
    keysToDelete: [...keysToDelete],
    baseKeys,
    ...(full && previous?.keys.length ? { prevKeys: previous.keys } : {}),
    entryKeys,
    ...(deps?.entryTags || Object.keys(entryTags).length ? { entryTags } : {}),
    ...(deps?.pluginKeys || Object.keys(pluginKeys).length ? { pluginKeys } : {}),
    ...(previous?.hashes ? { prevHashes: previous.hashes } : {}),
  };
}

function moduleStatements(plan: Plan, statements: Statements) {
  const { db, scope, site } = plan;
  if (site.modules.moments && scope !== "entry") {
    statements.moments = [db.prepare("SELECT COUNT(*) AS cnt FROM moments")];
  }
  if (site.modules.categories && scope !== "moments") {
    statements.categories = [db.prepare("SELECT slug FROM categories")];
  }
  return statements;
}

function addMoments(plan: Plan, rows: BatchRows) {
  if (!plan.site.modules.moments) return;
  const total = Number(rows.moments?.[0]?.cnt ?? 0);
  plan.addPaths(routes.buildMomentsPaths(plan.locales, plan.defaultLocale, total));
}

function addCategories(plan: Plan, rows: BatchRows) {
  for (const { slug } of rows.categories ?? []) {
    if (slug) plan.addPaths(plan.localized(`/categories/${slug}`));
  }
}

const LISTED_POST = `e.type = 'post' AND e.listed = 1 AND e.${PUBLISHED_SQL}`;
const TAG_LINKS = "FROM entry_tags et INNER JOIN tags tg ON tg.id = et.tag_id";
const TAG_ENTRIES = "INNER JOIN entries e ON e.id = et.entry_id";

async function planFull(plan: Plan, env: RinEnv, options: ChunkOptions = {}) {
  const { db, site, previous, pathsToWrite } = plan;
  const chunkSize = Math.max(1, options.entriesChunkSize ?? queries.MIRROR_FULL_ENTRIES_CHUNK_SIZE);
  const defaultTagSize = queries.MIRROR_FULL_ENTRY_TAGS_CHUNK_SIZE;
  const tagSize = Math.max(1, options.entryTagsChunkSize ?? defaultTagSize);
  const entrySql = `SELECT id, slug, type, listed, published_at, updated_at FROM entries
    WHERE type IN ('post', 'page') AND ${PUBLISHED_SQL} ORDER BY id ASC LIMIT ?`;
  const statements = moduleStatements(plan, {
    published: [db.prepare(entrySql).bind(chunkSize)],
    cache: [cacheStatement(db)],
  });
  if (site.modules.tags !== false) {
    const counts = `SELECT t.slug, COUNT(*) AS cnt FROM tags t INNER JOIN entry_tags et ON et.tag_id = t.id
      ${TAG_ENTRIES} WHERE ${LISTED_POST} GROUP BY t.slug`;
    const tags = `SELECT et.entry_id, et.tag_id, tg.slug ${TAG_LINKS}
      ${TAG_ENTRIES} WHERE ${LISTED_POST} ORDER BY et.entry_id ASC, et.tag_id ASC LIMIT ?`;
    statements.tags = [db.prepare(counts)];
    statements.allTags = [db.prepare(tags).bind(tagSize)];
  }
  const rows = await runBatch(db, statements);
  const entries = await queries.fetchRemainingPublishedEntries(db, rows.published ?? [], chunkSize);
  const tags = await queries.fetchRemainingEntryTags(db, rows.allTags ?? [], tagSize);
  plan.entryTags = queries.buildEntryTagsMap(tags);
  const listed = entries.filter((entry) => entry.type === "post" && entry.listed).length;
  const core = plan.corePaths(listed);
  const priority = new Set(["/", ...plan.localized("/"), "/archive", "/tags"]);
  plan.addPaths(core.filter((path) => priority.has(path)));
  plan.addPaths(core);
  queries.applyTagPlanRows({ ...plan, rows: rows.tags ?? [] });
  addMoments(plan, rows);
  addCategories(plan, rows);
  for (const entry of entries) {
    const paths = plan.entryPaths(entry);
    plan.addPaths(paths);
    plan.entryKeys[entry.id] = paths.map(routes.publicPathToR2Key);
  }
  const plugins = await queries.loadPluginMirrorPaths(env, db, site);
  plan.addPaths(plugins ?? []);
  const active = new Set([...pathsToWrite].map(routes.publicPathToR2Key));
  if (plugins === null) {
    plan.pluginKeys = previous?.pluginKeys ?? {};
    for (const keys of Object.values(plan.pluginKeys)) {
      for (const key of keys) active.add(key);
    }
  } else {
    plan.pluginKeys = queries.retainPluginKeys(previous?.pluginKeys, active) ?? {};
  }
  for (const key of previous?.keys ?? []) {
    if (!active.has(key)) plan.keysToDelete.add(key);
  }
  return result(plan, parseCache(rows.cache?.[0]));
}

async function planMoments(plan: Plan) {
  const statements = moduleStatements(plan, { cache: [cacheStatement(plan.db)] });
  const rows = await runBatch(plan.db, statements);
  addMoments(plan, rows);
  const active = new Set([...plan.pathsToWrite].map(routes.publicPathToR2Key));
  for (const key of plan.previous?.keys ?? []) {
    if (queries.MOMENTS_MIRROR_KEY_RE.test(key) && !active.has(key)) plan.keysToDelete.add(key);
  }
  return result(plan, parseCache(rows.cache?.[0]));
}

async function addEmbedPaths(plan: Plan, type: string, key?: string) {
  const sql = `SELECT ${key ? "" : "DISTINCT"} e.id, e.slug, e.type, e.published_at, e.updated_at
    FROM entry_embeds ee INNER JOIN entries e ON e.id = ee.entry_id
    WHERE ee.embed_type = ? ${key ? "AND ee.embed_key = ?" : ""} AND e.${PUBLISHED_SQL}`;
  try {
    const statement = plan.db.prepare(sql).bind(...(key ? [type, key] : [type]));
    const rows = await statement.all<Entry>();
    for (const entry of rows.results) plan.addPaths(plan.entryPaths(entry));
  } catch (error) {
    if (!isMissingTableError(error)) throw error;
  }
}

async function planPlugin(plan: Plan, env: RinEnv, hint: MirrorMutationHint) {
  const pluginId = hint.scope === "plugin" ? hint.pluginId?.trim() : undefined;
  if (hint.scope === "plugin" && !pluginId && !hint.embedType) return null;
  const cache = await cacheStatement(plan.db).all<CacheRow>();
  if (pluginId) {
    const paths = await queries.loadPluginMirrorPaths(env, plan.db, plan.site, pluginId);
    if (!paths) return null;
    plan.addPaths(paths);
    const active = new Set(paths.map(routes.publicPathToR2Key));
    for (const key of plan.pluginKeys[pluginId] ?? []) {
      if (!active.has(key)) plan.keysToDelete.add(key);
    }
    if (active.size) plan.pluginKeys[pluginId] = [...active];
    else delete plan.pluginKeys[pluginId];
  }
  if (hint.embedType) await addEmbedPaths(plan, hint.embedType, hint.embedKey);
  return result(plan, parseCache(cache.results[0]));
}

function chunkQueries(db: D1Database, values: (string | number)[]) {
  const chunks = queries.chunkValues(values);
  return (sql: (slots: string) => string) =>
    chunks.map((chunk) => {
      const slots = chunk.map(() => "?").join(", ");
      return db.prepare(sql(slots)).bind(...chunk);
    });
}

const TAG_COUNTS = `LEFT JOIN entry_tags et ON et.tag_id = t.id
  LEFT JOIN entries e ON e.id = et.entry_id AND ${LISTED_POST}`;

function entryStatements(plan: Plan, ids: number[], previous: Set<string>) {
  const { db } = plan;
  const byId = chunkQueries(db, ids);
  const entries = byId(
    (slots) =>
      `SELECT id, slug, type, published_at, updated_at FROM entries WHERE id IN (${slots}) AND ${PUBLISHED_SQL}`,
  );
  const cache = [cacheStatement(db)];
  if (plan.scope === "comment") return { cache, entries };
  const postCount = `SELECT COUNT(*) AS cnt FROM entries WHERE type = 'post' AND listed = 1 AND ${PUBLISHED_SQL}`;
  const statements = moduleStatements(plan, { posts: [db.prepare(postCount)], cache, entries });
  if (plan.site.modules.tags === false) return statements;
  const bySlug = chunkQueries(db, [...previous]);
  statements.tags = byId(
    (slots) => `WITH target_tags(tag_id) AS MATERIALIZED (
      SELECT DISTINCT tag_id FROM entry_tags WHERE entry_id IN (${slots}))
    SELECT t.slug, COUNT(e.id) AS cnt FROM target_tags tt INNER JOIN tags t ON t.id = tt.tag_id
    ${TAG_COUNTS} GROUP BY t.slug`,
  );
  statements.entryTags = byId(
    (slots) => `SELECT et.entry_id, tg.slug ${TAG_LINKS}
    ${TAG_ENTRIES} WHERE et.entry_id IN (${slots}) AND ${LISTED_POST}`,
  );
  statements.previousTags = bySlug(
    (slots) => `SELECT t.slug, COUNT(e.id) AS cnt FROM tags t
    ${TAG_COUNTS} WHERE t.slug IN (${slots}) GROUP BY t.slug`,
  );
  return statements;
}

function addTagChanges(plan: Plan, rows: BatchRows, previous: Set<string>, changed: boolean) {
  const counts = new Map<string, number>();
  for (const { slug, cnt } of rows.tags ?? []) {
    if (slug) counts.set(slug, Number(cnt ?? 1));
  }
  for (const { slug, cnt } of rows.previousTags ?? []) {
    if (slug) counts.set(slug, Number(cnt ?? 0));
  }
  // Tags deleted from the database still need their old pages removed.
  for (const slug of previous) {
    if (!counts.has(slug)) counts.set(slug, 0);
  }
  const tags = Array.from(counts, ([slug, cnt]) => ({ slug, cnt }));
  queries.applyTagPlanRows({ ...plan, rows: tags, manifestKeys: plan.previous?.keys });
  if (rows.tags && (changed || tags.some(({ cnt }) => cnt <= 0))) {
    plan.addPaths(plan.localized("/tags"));
  }
}

const POST_KEY = /^(?:[a-z]{2}(?:-[a-z]{2})?\/)?(?:posts?\/|\d{4}\/\d{2}\/)/i;
const SKIP_ENTRY_CORE =
  /^\/(?:robots\.txt|sitemap\.xsl)$|\/(?:moments(?:\/page\/\d+)?|friends|search|tags)$/;

async function planEntries(plan: Plan, hint: MirrorMutationHint) {
  const ids = queries.collectHintEntryIds(hint);
  if (!ids.length) return null;
  const { entryKeys, entryTags, pathsToWrite, keysToDelete } = plan;
  const previous = new Set(ids.flatMap((id) => entryTags[id] ?? []).filter(Boolean));
  const rows = await runBatch(plan.db, entryStatements(plan, ids, previous));
  const cache = parseCache(rows.cache?.[0]);
  const entries = rows.entries ?? [];
  if (hint.scope === "comment") {
    for (const entry of entries) plan.addPaths(plan.entryPaths(entry));
    return result(plan, cache);
  }
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const nextTags = queries.buildEntryTagsMap(rows.entryTags ?? []);
  const hot = hint.tier === "hot";
  const paths: string[] = [];
  let missing = false;
  let hadPost = false;
  let tagsChanged = false;
  for (const id of ids) {
    const old = entryKeys[id] ?? [];
    hadPost ||= old.some((key) => POST_KEY.test(key));
    const entry = byId.get(id);
    const localized = entry ? plan.entryPaths(entry) : [];
    paths.push(...localized);
    const keys = localized.map(routes.publicPathToR2Key);
    missing ||= !keys.length;
    if (hot) {
      if (keys.length) entryKeys[id] = [...new Set([...old, ...keys])];
      continue;
    }
    for (const key of old) {
      if (!keys.includes(key)) keysToDelete.add(key);
    }
    if (keys.length) entryKeys[id] = keys;
    else delete entryKeys[id];
    tagsChanged ||= !queries.sameStringSet(entryTags[id] ?? [], nextTags[id] ?? []);
    if (nextTags[id]) entryTags[id] = nextTags[id];
    else delete entryTags[id];
  }
  const pagesOnly =
    !missing && !hadPost && !previous.size && entries.every((entry) => entry.type === "page");
  if (hot || pagesOnly) {
    plan.addPaths(paths);
    if (!hot) pathsToWrite.add("/sitemap.xml");
    if (!pagesOnly) plan.addPaths(["/", ...plan.localized("/")]);
  } else {
    pathsToWrite.add("/");
    for (const entry of entries) plan.addPaths(plan.entryPaths(entry, [plan.defaultLocale]));
    pathsToWrite.add("/archive");
    plan.addPaths(plan.localized("/"));
    plan.addPaths(paths);
    const core = plan.corePaths(Number(rows.posts?.[0]?.cnt ?? 0));
    plan.addPaths(core.filter((path) => !SKIP_ENTRY_CORE.test(path)));
    addTagChanges(plan, rows, previous, missing || tagsChanged);
    addCategories(plan, rows);
  }
  return result(plan, cache);
}

export async function prepareMirrorPlan(
  env: RinEnv,
  hint: MirrorMutationHint,
  d1Bookmark?: string,
  options?: ChunkOptions,
): Promise<PreparedMirrorPlan | null> {
  const mirror = resolveMirrorBucket(env);
  if (!mirror || hint.scope === "none") return null;
  const db = resolveMirrorDb(env.DB, d1Bookmark);
  const [previous, preloaded] = await Promise.all([
    readMirrorManifest(mirror.bucket),
    hint.scope === "full" ? fetchSiteContextFast(db) : null,
  ]);
  if (hint.scope === "deps" && previous && !hint.structuralTables?.length) {
    const paths = hint.paths?.filter(Boolean);
    if (!paths?.length) return null;
    const [site, cache] = await Promise.all([
      fetchSiteContextFast(db),
      readMirrorR2CacheConfig(db),
    ]);
    const plan = createPlan(db, site, hint.scope, previous);
    plan.addPaths(paths);
    return result(plan, cache);
  }
  const site = preloaded ?? (await fetchSiteContextFast(db));
  if (hint.scope === "full" || hint.scope === "deps" || !previous) {
    if (hint.scope !== "full" && !site.initialized) return null;
    const plan = createPlan(db, site, "full", hint.scope === "full" ? previous : null);
    return planFull(plan, env, options);
  }
  const plan = createPlan(db, site, hint.scope, previous);
  if (hint.scope === "moments") return planMoments(plan);
  if (hint.scope === "plugin" || hint.scope === "embed") return planPlugin(plan, env, hint);
  if (hint.scope === "friends") {
    for (const path of plan.localized("/friends")) {
      if (site.modules.friends) plan.pathsToWrite.add(path);
      else plan.keysToDelete.add(routes.publicPathToR2Key(path));
    }
    const cache = await cacheStatement(db).all<CacheRow>();
    return result(plan, parseCache(cache.results[0]));
  }
  return planEntries(plan, hint);
}
