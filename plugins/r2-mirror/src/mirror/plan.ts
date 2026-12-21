import { buildEntryPath, getPostPermalinkFormatFromSite } from "@openrin/blog-core/contracts";
import { fetchSiteContextFast, isMissingTableError } from "@openrin/blog-core/fast-reader";
import {
  DEFAULT_R2_CACHE_CONFIG,
  normalizeR2CacheConfig,
  type PublicSiteConfig,
  type R2CacheConfig,
} from "@openrin/contracts";
import { SETTING_KEYS } from "@openrin/core";
import { buildLocalizedPath } from "@openrin/i18n/routing";
import { type RinEnv, resolveMirrorBucket } from "@openrin/server";
import { safeJsonParse } from "@openrin/server/utils";
import {
  buildCorePaths,
  buildMomentsPaths,
  entryToLocalizedPaths,
  MOMENTS_PAGE_SIZE,
  publicPathToR2Key,
} from "./paths.ts";
import {
  applyTagPlanRows,
  buildEntryTagsMap,
  chunkIds,
  chunkValues,
  collectHintEntryIds,
  type EntryTagRow,
  fetchRemainingEntryTags,
  fetchRemainingPublishedEntries,
  loadPluginMirrorPaths,
  MIRROR_FULL_ENTRIES_CHUNK_SIZE,
  MIRROR_FULL_ENTRY_TAGS_CHUNK_SIZE,
  MOMENTS_MIRROR_KEY_RE,
  retainPluginKeys,
  sameStringSet,
} from "./plan-queries.ts";
import { readMirrorManifest, resolveMirrorDb } from "./storage.ts";
import { type MirrorMutationHint, PUBLISHED_SQL, type PublishedEntryRow } from "./types.ts";

export { MIRROR_FULL_ENTRIES_CHUNK_SIZE };

async function addPathsForEmbed(
  db: D1Database,
  embedType: string,
  embedKey: string | undefined,
  enabledLocales: readonly string[],
  defaultLocale: string,
  permalinkFormat: ReturnType<typeof getPostPermalinkFormatFromSite>,
  pathsToWrite: Set<string>,
): Promise<void> {
  try {
    const sql = embedKey
      ? `SELECT e.id, e.slug, e.type, e.published_at, e.updated_at
         FROM entry_embeds ee
         INNER JOIN entries e ON e.id = ee.entry_id
         WHERE ee.embed_type = ? AND ee.embed_key = ? AND e.${PUBLISHED_SQL}`
      : `SELECT DISTINCT e.id, e.slug, e.type, e.published_at, e.updated_at
         FROM entry_embeds ee
         INNER JOIN entries e ON e.id = ee.entry_id
         WHERE ee.embed_type = ? AND e.${PUBLISHED_SQL}`;
    const stmt = embedKey
      ? db.prepare(sql).bind(embedType, embedKey)
      : db.prepare(sql).bind(embedType);
    const res = await stmt.all<{
      id: number;
      slug: string;
      type: "post" | "page";
      published_at: string | null;
      updated_at: string;
    }>();
    for (const row of res.results ?? []) {
      for (const p of entryToLocalizedPaths(row, enabledLocales, defaultLocale, permalinkFormat)) {
        pathsToWrite.add(p);
      }
    }
  } catch (err) {
    if (isMissingTableError(err)) return;
    throw err;
  }
}

export interface PreparedMirrorPlan {
  scope: string;
  epoch: number;
  pathsToWrite: string[];
  keysToDelete: string[];
  baseKeys: string[];
  prevKeys?: string[];
  entryKeys: Record<string, string[]>;
  entryTags?: Record<string, string[]>;
  pluginKeys?: Record<string, string[]>;
  prevHashes?: Record<string, string>;
  preloadedSite?: PublicSiteConfig;
  r2Cache?: R2CacheConfig;
}

function parseR2CacheFromSettingResult(res: D1Result<unknown> | undefined): R2CacheConfig {
  const rawJson = (res?.results?.[0] as { value_json?: string } | undefined)?.value_json;
  if (!rawJson) return DEFAULT_R2_CACHE_CONFIG;
  const parsed = safeJsonParse<unknown>(rawJson, null);
  return parsed ? normalizeR2CacheConfig(parsed) : DEFAULT_R2_CACHE_CONFIG;
}

function prepareR2CacheStatement(db: D1Database): D1PreparedStatement {
  return db
    .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
    .bind(SETTING_KEYS.R2_CACHE_CONFIG);
}

type OptionalMirrorTable = "moments" | "categories" | "tags";

function isOptionalSchemaMissing(err: unknown, key: OptionalMirrorTable): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  if (!isMissingTableError(err)) return false;
  if (key === "tags") {
    return msg.includes("no such table: tags") || msg.includes("no such table: entry_tags");
  }
  return msg.includes(`no such table: ${key}`);
}

async function runBatchWithOptionalTables(
  db: D1Database,
  baseStmts: D1PreparedStatement[],
  optional: Array<{ key: OptionalMirrorTable; stmt: D1PreparedStatement }>,
): Promise<{
  baseResults: D1Result<unknown>[];
  optionalResults: Partial<Record<OptionalMirrorTable, D1Result<unknown>>>;
  optionalMulti: Partial<Record<OptionalMirrorTable, D1Result<unknown>[]>>;
}> {
  let active = [...optional];
  while (true) {
    try {
      const results = await db.batch([...baseStmts, ...active.map((o) => o.stmt)]);
      const optionalResults: Partial<Record<OptionalMirrorTable, D1Result<unknown>>> = {};
      const optionalMulti: Partial<Record<OptionalMirrorTable, D1Result<unknown>[]>> = {};
      for (let i = 0; i < active.length; i += 1) {
        const res = results[baseStmts.length + i];
        if (!res) continue;
        const k = active[i]!.key;
        optionalResults[k] = res;
        const list = optionalMulti[k] ?? [];
        list.push(res);
        optionalMulti[k] = list;
      }
      return {
        baseResults: results.slice(0, baseStmts.length),
        optionalResults,
        optionalMulti,
      };
    } catch (err) {
      if (active.length === 0) throw err;
      const next = active.filter((o) => !isOptionalSchemaMissing(err, o.key));
      if (next.length === active.length) throw err;
      active = next;
    }
  }
}

function prioritizeFullPaths(
  paths: readonly string[],
  locales: readonly string[],
  defaultLocale: string,
): string[] {
  const priority = new Set<string>([
    buildLocalizedPath("/", defaultLocale as never, defaultLocale as never),
    ...locales.map((loc) => buildLocalizedPath("/", loc as never, defaultLocale as never)),
    buildLocalizedPath("/archive", defaultLocale as never, defaultLocale as never),
    buildLocalizedPath("/tags", defaultLocale as never, defaultLocale as never),
  ]);
  const head: string[] = [];
  const rest: string[] = [];
  for (const p of paths) {
    if (priority.has(p)) head.push(p);
    else rest.push(p);
  }
  return [...head, ...rest];
}

export async function prepareMirrorPlan(
  env: RinEnv,
  hint: MirrorMutationHint,
  d1Bookmark?: string,
  options?: { entriesChunkSize?: number; entryTagsChunkSize?: number },
): Promise<PreparedMirrorPlan | null> {
  const mirror = resolveMirrorBucket(env);
  if (!mirror || hint.scope === "none") return null;

  const db = resolveMirrorDb(env.DB, d1Bookmark);
  const manifest = hint.scope === "full" ? null : await readMirrorManifest(mirror.bucket);

  if (hint.scope === "deps" && manifest && !hint.structuralTables?.length) {
    const uniquePaths = [...new Set((hint.paths ?? []).filter(Boolean))];
    if (uniquePaths.length === 0) return null;
    const [site, cacheRow] = await Promise.all([
      fetchSiteContextFast(db),
      prepareR2CacheStatement(db)
        .first<{ value_json?: string }>()
        .catch(() => null),
    ]);
    const r2Cache = cacheRow?.value_json
      ? normalizeR2CacheConfig(safeJsonParse<unknown>(cacheRow.value_json, DEFAULT_R2_CACHE_CONFIG))
      : DEFAULT_R2_CACHE_CONFIG;
    return {
      scope: "deps",
      epoch: site.cacheEpoch,
      pathsToWrite: uniquePaths,
      keysToDelete: [],
      baseKeys: manifest.keys,
      entryKeys: manifest.entryKeys,
      ...(manifest.entryTags ? { entryTags: manifest.entryTags } : {}),
      ...(manifest.pluginKeys ? { pluginKeys: manifest.pluginKeys } : {}),
      ...(manifest.hashes ? { prevHashes: manifest.hashes } : {}),
      preloadedSite: site,
      r2Cache,
    };
  }

  if (hint.scope === "full" || hint.scope === "deps" || !manifest) {
    const [prev, site] = await Promise.all([
      hint.scope === "full" ? readMirrorManifest(mirror.bucket) : Promise.resolve(null),
      fetchSiteContextFast(db),
    ]);
    if (hint.scope !== "full" && !site.initialized) {
      return null;
    }
    const permalinkFormat = getPostPermalinkFormatFromSite(site);
    const optionalStmts: Array<{ key: OptionalMirrorTable; stmt: D1PreparedStatement }> = [];
    if (site.modules.moments) {
      optionalStmts.push({
        key: "moments",
        stmt: db.prepare("SELECT COUNT(*) AS cnt FROM moments"),
      });
    }
    if (site.modules.categories) {
      optionalStmts.push({
        key: "categories",
        stmt: db.prepare("SELECT slug FROM categories"),
      });
    }
    const chunkSize = Math.max(1, options?.entriesChunkSize ?? MIRROR_FULL_ENTRIES_CHUNK_SIZE);
    const tagChunkSize = Math.max(
      1,
      options?.entryTagsChunkSize ?? MIRROR_FULL_ENTRY_TAGS_CHUNK_SIZE,
    );
    if (site.modules.tags !== false) {
      optionalStmts.push(
        {
          key: "tags",
          stmt: db.prepare(
            `SELECT t.slug, COUNT(*) AS cnt FROM tags t INNER JOIN entry_tags et ON et.tag_id = t.id INNER JOIN entries e ON e.id = et.entry_id WHERE e.type = 'post' AND e.listed = 1 AND e.${PUBLISHED_SQL} GROUP BY t.slug`,
          ),
        },
        {
          key: "tags",
          stmt: db
            .prepare(
              `SELECT et.entry_id, et.tag_id, tg.slug FROM entry_tags et INNER JOIN tags tg ON tg.id = et.tag_id INNER JOIN entries e ON e.id = et.entry_id WHERE e.type = 'post' AND e.listed = 1 AND e.${PUBLISHED_SQL} ORDER BY et.entry_id ASC, et.tag_id ASC LIMIT ?`,
            )
            .bind(tagChunkSize),
        },
      );
    }
    const {
      baseResults: [entriesRes, cacheRes],
      optionalResults,
      optionalMulti,
    } = await runBatchWithOptionalTables(
      db,
      [
        db
          .prepare(
            `SELECT id, slug, type, listed, published_at, updated_at FROM entries WHERE type IN ('post', 'page') AND ${PUBLISHED_SQL} ORDER BY id ASC LIMIT ?`,
          )
          .bind(chunkSize),
        prepareR2CacheStatement(db),
      ],
      optionalStmts,
    );
    const [tagsRes, entryTagsRes] = optionalMulti.tags ?? [];
    const r2Cache = parseR2CacheFromSettingResult(cacheRes);
    const firstPage = (entriesRes?.results ?? []) as PublishedEntryRow[];
    const entries = await fetchRemainingPublishedEntries(db, firstPage, chunkSize);
    const entryTagRows = await fetchRemainingEntryTags(
      db,
      (entryTagsRes?.results ?? []) as EntryTagRow[],
      tagChunkSize,
    );
    const entryTags = buildEntryTagsMap(entryTagRows);
    const listedPosts = entries.filter((e) => e.type === "post" && Boolean(e.listed)).length;
    const { enabledLocales, defaultLocale } = site.i18n;
    const paths = new Set(
      buildCorePaths(enabledLocales, defaultLocale, listedPosts, site.pageSize, site.modules),
    );
    applyTagPlanRows({
      rows: (tagsRes?.results ?? []) as Array<{ slug: string; cnt?: number }>,
      locales: enabledLocales,
      defaultLocale,
      pageSize: site.pageSize,
      pathsToWrite: paths,
    });
    if (site.modules.moments) {
      const totalMoments = Number(
        (optionalResults.moments?.results?.[0] as { cnt?: number } | undefined)?.cnt ?? 0,
      );
      for (const p of buildMomentsPaths(
        enabledLocales,
        defaultLocale,
        totalMoments,
        MOMENTS_PAGE_SIZE,
      )) {
        paths.add(p);
      }
    }
    if (site.modules.categories) {
      const catSlugs = ((optionalResults.categories?.results ?? []) as Array<{ slug: string }>)
        .map((r) => r.slug)
        .filter(Boolean);
      for (const slug of catSlugs) {
        for (const loc of enabledLocales) {
          paths.add(
            buildLocalizedPath(`/categories/${slug}`, loc as never, defaultLocale as never),
          );
        }
      }
    }
    const entryKeys: Record<string, string[]> = {};
    for (const entry of entries) {
      const ePaths = entryToLocalizedPaths(entry, enabledLocales, defaultLocale, permalinkFormat);
      entryKeys[String(entry.id)] = ePaths.map(publicPathToR2Key);
      for (const p of ePaths) paths.add(p);
    }
    const pluginPaths = await loadPluginMirrorPaths(env, db, site);
    const preservedPluginKeys = new Set<string>();
    if (pluginPaths === null) {
      if (prev?.pluginKeys) {
        for (const keys of Object.values(prev.pluginKeys)) {
          for (const k of keys) preservedPluginKeys.add(k);
        }
      }
    } else {
      for (const p of pluginPaths) paths.add(p);
    }
    const plannedKeys = new Set([...paths].map(publicPathToR2Key));
    const pluginKeys =
      pluginPaths === null
        ? prev?.pluginKeys
          ? { ...prev.pluginKeys }
          : undefined
        : retainPluginKeys(prev?.pluginKeys, plannedKeys);
    const keysToDelete = (prev?.keys ?? []).filter(
      (k) => !plannedKeys.has(k) && !preservedPluginKeys.has(k),
    );
    const prevKeys = prev?.keys.length ? [...prev.keys] : undefined;
    return {
      scope: "full",
      epoch: site.cacheEpoch,
      pathsToWrite: prioritizeFullPaths([...paths], enabledLocales, defaultLocale),
      keysToDelete,
      baseKeys: [],
      ...(prevKeys ? { prevKeys } : {}),
      entryKeys,
      ...(Object.keys(entryTags).length > 0 ? { entryTags } : {}),
      ...(pluginKeys ? { pluginKeys } : {}),
      ...(prev?.hashes ? { prevHashes: { ...prev.hashes } } : {}),
      preloadedSite: site,
      r2Cache,
    };
  }

  const site = await fetchSiteContextFast(db);
  const permalinkFormat = getPostPermalinkFormatFromSite(site);
  const { enabledLocales, defaultLocale } = site.i18n;
  const lp = (p: string, loc: string) =>
    buildLocalizedPath(p, loc as never, defaultLocale as never);
  const pathsToWrite = new Set<string>();
  const keysToDelete = new Set<string>();
  const keySet = new Set(manifest.keys);
  const entryKeys = { ...manifest.entryKeys };
  const entryTags = { ...(manifest.entryTags ?? {}) };
  const pluginKeys = manifest.pluginKeys ? { ...manifest.pluginKeys } : undefined;
  let nextPluginKeys = pluginKeys;
  let r2Cache: R2CacheConfig | undefined;

  if (hint.scope === "moments") {
    const enabled = Boolean(site.modules.moments);
    const {
      baseResults: [cacheRes],
      optionalResults,
    } = await runBatchWithOptionalTables(
      db,
      [prepareR2CacheStatement(db)],
      enabled ? [{ key: "moments", stmt: db.prepare("SELECT COUNT(*) AS cnt FROM moments") }] : [],
    );
    r2Cache = parseR2CacheFromSettingResult(cacheRes);
    const totalMoments = enabled
      ? Number((optionalResults.moments?.results?.[0] as { cnt?: number } | undefined)?.cnt ?? 0)
      : 0;
    const plannedPaths = enabled
      ? buildMomentsPaths(enabledLocales, defaultLocale, totalMoments, MOMENTS_PAGE_SIZE)
      : [];
    const plannedKeys = new Set(plannedPaths.map(publicPathToR2Key));
    for (const p of plannedPaths) {
      pathsToWrite.add(p);
    }
    for (const existingKey of manifest.keys) {
      if (MOMENTS_MIRROR_KEY_RE.test(existingKey) && !plannedKeys.has(existingKey)) {
        keysToDelete.add(existingKey);
      }
    }
  } else if (hint.scope === "friends") {
    const cacheRes = await prepareR2CacheStatement(db).all();
    r2Cache = parseR2CacheFromSettingResult(cacheRes);
    const enabled = Boolean(site.modules.friends);
    for (const loc of enabledLocales) {
      const p = lp("/friends", loc);
      if (enabled) pathsToWrite.add(p);
      else keysToDelete.add(publicPathToR2Key(p));
    }
  } else if (hint.scope === "plugin") {
    const pluginId = hint.pluginId?.trim();
    if (!pluginId && !hint.embedType) return null;
    const cacheRes = await prepareR2CacheStatement(db).all();
    r2Cache = parseR2CacheFromSettingResult(cacheRes);
    if (pluginId) {
      const pluginPaths = await loadPluginMirrorPaths(env, db, site, pluginId);
      if (pluginPaths === null) {
        return null;
      }
      const plannedPluginKeys = [...new Set(pluginPaths.map(publicPathToR2Key))];
      const plannedKeySet = new Set(plannedPluginKeys);
      for (const p of pluginPaths) pathsToWrite.add(p);
      const prevPluginKeys = nextPluginKeys?.[pluginId] ?? [];
      for (const oldKey of prevPluginKeys) {
        if (!plannedKeySet.has(oldKey)) keysToDelete.add(oldKey);
      }
      if (plannedPluginKeys.length > 0) {
        nextPluginKeys = { ...(nextPluginKeys ?? {}), [pluginId]: plannedPluginKeys };
      } else if (nextPluginKeys) {
        delete nextPluginKeys[pluginId];
      }
    }
    if (hint.embedType) {
      await addPathsForEmbed(
        db,
        hint.embedType,
        hint.embedKey,
        enabledLocales,
        defaultLocale,
        permalinkFormat,
        pathsToWrite,
      );
    }
  } else if (hint.scope === "embed") {
    const cacheRes = await prepareR2CacheStatement(db).all();
    r2Cache = parseR2CacheFromSettingResult(cacheRes);
    if (hint.embedType) {
      await addPathsForEmbed(
        db,
        hint.embedType,
        hint.embedKey,
        enabledLocales,
        defaultLocale,
        permalinkFormat,
        pathsToWrite,
      );
    }
  } else if (hint.scope === "comment") {
    const targetEntryIds = collectHintEntryIds(hint);
    if (targetEntryIds.length === 0) {
      return null;
    }
    const idChunks = chunkIds(targetEntryIds);
    const batchRes = await db.batch([
      prepareR2CacheStatement(db),
      ...idChunks.map((chunk) =>
        db
          .prepare(
            `SELECT id, slug, type, published_at, updated_at FROM entries WHERE id IN (${chunk.map(() => "?").join(", ")}) AND ${PUBLISHED_SQL}`,
          )
          .bind(...chunk),
      ),
    ]);
    r2Cache = parseR2CacheFromSettingResult(batchRes[0]);
    for (let i = 1; i < batchRes.length; i += 1) {
      const res = batchRes[i];
      for (const row of (res?.results ?? []) as Array<{
        id: number;
        slug: string;
        type: "post" | "page";
        published_at?: string | null;
        updated_at?: string | null;
      }>) {
        for (const p of entryToLocalizedPaths(
          row,
          enabledLocales,
          defaultLocale,
          permalinkFormat,
        )) {
          pathsToWrite.add(p);
        }
      }
    }
  } else if (hint.scope === "entry") {
    const targetEntryIds = collectHintEntryIds(hint);
    if (targetEntryIds.length === 0) {
      return null;
    }
    const idChunks = chunkIds(targetEntryIds);
    const prevTagSlugs = new Set<string>();
    for (const id of targetEntryIds) {
      for (const slug of entryTags[String(id)] ?? []) {
        if (slug) prevTagSlugs.add(slug);
      }
    }
    const prevTagChunks = chunkValues([...prevTagSlugs]);
    const entryStmts = idChunks.map((chunk) =>
      db
        .prepare(
          `SELECT id, slug, type, published_at, updated_at FROM entries WHERE id IN (${chunk.map(() => "?").join(", ")}) AND ${PUBLISHED_SQL}`,
        )
        .bind(...chunk),
    );
    const tagStmts = idChunks.map((chunk) =>
      db
        .prepare(
          `WITH target_tags(tag_id) AS MATERIALIZED (SELECT DISTINCT tag_id FROM entry_tags WHERE entry_id IN (${chunk.map(() => "?").join(", ")})) SELECT t.slug, COUNT(e.id) AS cnt FROM target_tags tt INNER JOIN tags t ON t.id = tt.tag_id LEFT JOIN entry_tags et ON et.tag_id = tt.tag_id LEFT JOIN entries e ON e.id = et.entry_id AND e.type = 'post' AND e.listed = 1 AND e.${PUBLISHED_SQL} GROUP BY t.slug`,
        )
        .bind(...chunk),
    );
    const entryTagStmts = idChunks.map((chunk) =>
      db
        .prepare(
          `SELECT et.entry_id, tg.slug FROM entry_tags et INNER JOIN tags tg ON tg.id = et.tag_id INNER JOIN entries e ON e.id = et.entry_id WHERE et.entry_id IN (${chunk.map(() => "?").join(", ")}) AND e.type = 'post' AND e.listed = 1 AND e.${PUBLISHED_SQL}`,
        )
        .bind(...chunk),
    );
    const prevTagStmts = prevTagChunks.map((chunk) =>
      db
        .prepare(
          `SELECT t.slug, COUNT(e.id) AS cnt FROM tags t LEFT JOIN entry_tags et ON et.tag_id = t.id LEFT JOIN entries e ON e.id = et.entry_id AND e.type = 'post' AND e.listed = 1 AND e.${PUBLISHED_SQL} WHERE t.slug IN (${chunk.map(() => "?").join(", ")}) GROUP BY t.slug`,
        )
        .bind(...chunk),
    );
    const optionalStmts: Array<{ key: OptionalMirrorTable; stmt: D1PreparedStatement }> = [];
    if (site.modules.categories) {
      optionalStmts.push({
        key: "categories",
        stmt: db.prepare("SELECT slug FROM categories"),
      });
    }
    if (site.modules.tags !== false) {
      for (const stmt of [...tagStmts, ...entryTagStmts, ...prevTagStmts]) {
        optionalStmts.push({ key: "tags", stmt });
      }
    }
    const {
      baseResults: batchRes,
      optionalResults,
      optionalMulti,
    } = await runBatchWithOptionalTables(
      db,
      [
        db.prepare(
          `SELECT COUNT(*) AS cnt FROM entries WHERE type = 'post' AND listed = 1 AND ${PUBLISHED_SQL}`,
        ),
        prepareR2CacheStatement(db),
        ...entryStmts,
      ],
      optionalStmts,
    );
    const tagBatchRes = optionalMulti.tags ?? [];
    const countRow = batchRes[0];
    r2Cache = parseR2CacheFromSettingResult(batchRes[1]);
    const entries: Array<{
      id: number;
      slug: string;
      type: "post" | "page";
      published_at?: string | null;
      updated_at?: string | null;
    }> = [];
    for (let i = 0; i < entryStmts.length; i += 1) {
      for (const row of (batchRes[2 + i]?.results ?? []) as Array<{
        id: number;
        slug: string;
        type: "post" | "page";
        published_at?: string | null;
        updated_at?: string | null;
      }>) {
        entries.push(row);
      }
    }
    const nextEntryTagsById = new Map<number, string[]>();
    for (let i = 0; i < entryTagStmts.length; i += 1) {
      for (const row of (tagBatchRes[tagStmts.length + i]?.results ?? []) as Array<{
        entry_id?: number;
        slug?: string;
      }>) {
        if (typeof row.entry_id !== "number" || typeof row.slug !== "string" || !row.slug) {
          continue;
        }
        const list = nextEntryTagsById.get(row.entry_id) ?? [];
        if (!list.includes(row.slug)) list.push(row.slug);
        nextEntryTagsById.set(row.entry_id, list);
      }
    }
    const entriesById = new Map(entries.map((e) => [e.id, e]));
    let hasMissingEntry = false;
    let hadPrevPostKey = false;
    let tagsChanged = false;
    const allNewEntryPaths: string[] = [];
    const isHotTier = hint.tier === "hot";
    for (const id of targetEntryIds) {
      const entryIdStr = String(id);
      const prevEntryKeys = entryKeys[entryIdStr] ?? [];
      if (
        prevEntryKeys.some((k) =>
          /^(?:[a-z]{2}(?:-[a-z]{2})?\/)?(?:posts?\/|\d{4}\/\d{2}\/)/i.test(k),
        )
      ) {
        hadPrevPostKey = true;
      }
      const entry = entriesById.get(id) ?? null;
      const newEntryPaths = entry
        ? entryToLocalizedPaths(entry, enabledLocales, defaultLocale, permalinkFormat)
        : [];
      const newEntryKeys = newEntryPaths.map(publicPathToR2Key);
      if (isHotTier) {
        if (newEntryKeys.length > 0) {
          entryKeys[entryIdStr] = [...new Set([...prevEntryKeys, ...newEntryKeys])];
          allNewEntryPaths.push(...newEntryPaths);
        } else {
          hasMissingEntry = true;
        }
        continue;
      }
      for (const oldKey of prevEntryKeys) {
        if (!newEntryKeys.includes(oldKey)) keysToDelete.add(oldKey);
      }
      if (newEntryKeys.length > 0) {
        entryKeys[entryIdStr] = newEntryKeys;
        allNewEntryPaths.push(...newEntryPaths);
      } else {
        delete entryKeys[entryIdStr];
        hasMissingEntry = true;
      }

      const prevSlugs = entryTags[entryIdStr] ?? [];
      const nextSlugs = nextEntryTagsById.get(id) ?? [];
      if (!sameStringSet(prevSlugs, nextSlugs)) {
        tagsChanged = true;
      }
      if (nextSlugs.length > 0) {
        entryTags[entryIdStr] = nextSlugs;
      } else {
        delete entryTags[entryIdStr];
      }
    }
    const isPureStaticPageUpdate =
      !hasMissingEntry &&
      entries.length > 0 &&
      entries.every((e) => e.type === "page") &&
      !hadPrevPostKey &&
      prevTagSlugs.size === 0;
    if (isHotTier) {
      for (const p of allNewEntryPaths) pathsToWrite.add(p);
      if (!isPureStaticPageUpdate) {
        pathsToWrite.add(lp("/", defaultLocale));
        for (const loc of enabledLocales) {
          if (loc !== defaultLocale) pathsToWrite.add(lp("/", loc));
        }
      }
    } else if (isPureStaticPageUpdate) {
      for (const p of allNewEntryPaths) pathsToWrite.add(p);
      pathsToWrite.add("/sitemap.xml");
    } else {
      const listedPosts = Number(
        (countRow?.results?.[0] as { cnt?: number } | undefined)?.cnt ?? 0,
      );
      pathsToWrite.add(lp("/", defaultLocale));
      for (const entry of entries) {
        pathsToWrite.add(
          lp(
            buildEntryPath(
              {
                id: entry.id,
                slug: entry.slug,
                type: entry.type,
                publishedAt: entry.published_at,
                updatedAt: entry.updated_at,
              },
              permalinkFormat,
            ),
            defaultLocale,
          ),
        );
      }
      pathsToWrite.add(lp("/archive", defaultLocale));
      for (const loc of enabledLocales) {
        if (loc !== defaultLocale) pathsToWrite.add(lp("/", loc));
      }
      for (const p of allNewEntryPaths) pathsToWrite.add(p);
      for (const p of buildCorePaths(
        enabledLocales,
        defaultLocale,
        listedPosts,
        site.pageSize,
        site.modules,
      )) {
        if (
          p !== "/robots.txt" &&
          p !== "/sitemap.xsl" &&
          !p.endsWith("/moments") &&
          !/\/moments\/page\/\d+$/.test(p) &&
          !p.endsWith("/friends") &&
          !p.endsWith("/search") &&
          !p.endsWith("/tags")
        ) {
          pathsToWrite.add(p);
        }
      }
      const tagCounts = new Map<string, number>();
      for (let i = 0; i < tagStmts.length; i += 1) {
        for (const row of (tagBatchRes[i]?.results ?? []) as Array<{
          slug?: string;
          cnt?: number;
        }>) {
          if (typeof row.slug === "string" && row.slug) {
            tagCounts.set(row.slug, Number(row.cnt ?? 1));
          }
        }
      }
      const prevTagOffset = tagStmts.length + entryTagStmts.length;
      for (let i = 0; i < prevTagStmts.length; i += 1) {
        for (const row of (tagBatchRes[prevTagOffset + i]?.results ?? []) as Array<{
          slug?: string;
          cnt?: number;
        }>) {
          if (typeof row.slug === "string" && row.slug) {
            tagCounts.set(row.slug, Number(row.cnt ?? 0));
          }
        }
      }
      // Tags deleted from the tags table or absent from DB results still need 0-count cleanup.
      for (const slug of prevTagSlugs) {
        if (!tagCounts.has(slug)) {
          tagCounts.set(slug, 0);
        }
      }
      const tagRows = [...tagCounts.entries()].map(([slug, cnt]) => ({ slug, cnt }));
      applyTagPlanRows({
        rows: tagRows,
        locales: enabledLocales,
        defaultLocale,
        pageSize: site.pageSize,
        pathsToWrite,
        manifestKeys: manifest.keys,
        keysToDelete,
      });
      if (
        site.modules.tags !== false &&
        optionalMulti.tags &&
        (hasMissingEntry || tagsChanged || tagRows.some((r) => r.cnt <= 0))
      ) {
        for (const loc of enabledLocales) pathsToWrite.add(lp("/tags", loc));
      }
      if (site.modules.categories) {
        const catSlugs = ((optionalResults.categories?.results ?? []) as Array<{ slug?: string }>)
          .map((r) => r.slug)
          .filter((s): s is string => Boolean(s));
        for (const slug of catSlugs) {
          for (const loc of enabledLocales) pathsToWrite.add(lp(`/categories/${slug}`, loc));
        }
      }
    }
  }

  for (const k of keysToDelete) keySet.delete(k);
  const prevHashes = manifest.hashes ? { ...manifest.hashes } : undefined;
  if (prevHashes) {
    for (const k of keysToDelete) delete prevHashes[k];
  }
  return {
    scope: hint.scope,
    epoch: site.cacheEpoch,
    pathsToWrite: [...pathsToWrite],
    keysToDelete: [...keysToDelete],
    baseKeys: [...keySet],
    entryKeys,
    ...(Object.keys(entryTags).length > 0 ? { entryTags } : {}),
    ...(nextPluginKeys && Object.keys(nextPluginKeys).length > 0
      ? { pluginKeys: nextPluginKeys }
      : {}),
    ...(prevHashes ? { prevHashes } : {}),
    preloadedSite: site,
    ...(r2Cache ? { r2Cache } : {}),
  };
}
