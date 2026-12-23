import { fetchSiteContextFast } from "@openrin/blog-core/fast-reader";
import type { PublicSiteConfig, R2CacheConfig } from "@openrin/contracts";
import type { RinEnv } from "@openrin/server";
import { resolveMirrorBucket } from "@openrin/server/bindings";
import { lookupAffectedPages } from "@openrin/server/input-provenance";
import { collectPluginMirrorPaths } from "@openrin/web-host";
import { archivePaths, loadInventory } from "./inventory.ts";
import {
  buildCorePaths,
  buildMomentsPaths,
  entryToLocalizedPaths,
  filterKeyGroups,
  normalizeMirrorPath,
  publicPathToR2Key,
} from "./paths.ts";
import { readMirrorManifest, readMirrorR2CacheConfig, resolveMirrorDb } from "./storage.ts";
import type { MirrorJobPlan, MirrorManifest, MirrorMutationHint } from "./types.ts";

export function isGlobalStructure(table: string) {
  return table === "site_settings" || table.startsWith("setting:");
}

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

async function loadPluginMirrorPaths(env: RinEnv, db: D1Database, site: PublicSiteConfig) {
  try {
    return await collectPluginMirrorPaths(env, db, site);
  } catch (err) {
    console.error("[mirror] Failed to collect plugin paths", err);
    return null;
  }
}

function pluginInventory(
  previous: MirrorManifest["pluginKeys"],
  paths: string[] | null,
  reconcile: boolean,
  site: PublicSiteConfig,
) {
  // A host may catch an individual plugin's enumeration error and return a partial list.
  const current = pathsByKey(paths ?? []);
  const uncertain = new Set<string>();
  for (const [id, keys] of Object.entries(previous ?? {})) {
    if (
      paths === null ||
      (reconcile && site.modules[id] !== false && !keys.some((key) => current.has(key)))
    ) {
      for (const key of keys) uncertain.add(key);
    }
  }
  const groups = filterKeyGroups(previous, (key) => current.has(key) || uncertain.has(key)) ?? {};
  const known = new Set(Object.values(groups).flat());
  // The SDK returns a flat list. Retain previously ungrouped routes on future collection failures.
  const discovered = [...current.keys()].filter((key) => !known.has(key));
  if (discovered.length) groups["*"] = [...(groups["*"] ?? []), ...discovered];
  return { baseKeys: [...uncertain], pluginKeys: Object.keys(groups).length ? groups : undefined };
}

async function planInventory(
  env: RinEnv,
  db: D1Database,
  site: PublicSiteConfig,
  previous: MirrorManifest | null,
  hint: MirrorMutationHint,
  size: number,
  cache?: R2CacheConfig,
): Promise<PreparedMirrorPlan> {
  const reconcile =
    previous && hint.scope === "deps" && !hint.structuralTables?.some(isGlobalStructure);
  const targets = new Set(hint.targets);
  const affected = new Set(pathsByKey(hint.paths ?? []).keys());
  const [rows, pluginPaths] = await Promise.all([
    loadInventory(db, site, size, targets, cache),
    loadPluginMirrorPaths(env, db, site),
  ]);
  const { enabledLocales, defaultLocale } = site.i18n;
  const { entries, modules } = rows;
  const count = entries.filter((entry) => entry.type === "post" && entry.listed).length;
  const paths = buildCorePaths(enabledLocales, defaultLocale, count, site.pageSize, modules);
  paths.push(...archivePaths(rows, site, targets, affected));
  if (modules.moments) {
    paths.push(...buildMomentsPaths(enabledLocales, defaultLocale, rows.moments));
  }
  const entryKeys: Record<string, string[]> = {};
  for (const entry of entries) {
    const localized = entryToLocalizedPaths(entry, site);
    entryKeys[entry.id] = localized.map(publicPathToR2Key);
    paths.push(...localized);
    if (targets.has(`entry:${entry.id}`)) for (const key of entryKeys[entry.id]!) affected.add(key);
  }
  const byKey = pathsByKey(paths.concat(pluginPaths ?? []));
  const { baseKeys, pluginKeys } = pluginInventory(
    previous?.pluginKeys,
    pluginPaths,
    Boolean(reconcile),
    site,
  );
  const active = new Set([...byKey.keys(), ...baseKeys]);
  const prevKeys = previous?.keys ?? [];
  const keysToDelete = [...new Set(prevKeys.filter((key) => !active.has(key)))];
  if (reconcile) {
    const existing = new Set(prevKeys);
    for (const key of byKey.keys()) {
      if (existing.has(key) && !affected.has(key)) {
        baseKeys.push(key);
        byKey.delete(key);
      }
    }
  }
  const prevHashes = previous?.hashes;
  if (prevHashes) {
    for (const key of Object.keys(prevHashes)) if (!active.has(key)) delete prevHashes[key];
  }
  return {
    scope: reconcile ? "deps" : "full",
    epoch: site.cacheEpoch,
    preloadedSite: site,
    r2Cache: rows.r2Cache,
    pathsToWrite: [...byKey.values()],
    baseKeys: [...new Set(baseKeys)].filter((key) => !byKey.has(key)),
    keysToDelete,
    prevKeys,
    prevHashes,
    entryKeys,
    pluginKeys,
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
  // A preceding publisher can add readers between API lookup and execution.
  const [previous, site, r2Cache, latest] = await Promise.all([
    readMirrorManifest(mirror.bucket),
    fetchSiteContextFast(db),
    deps ? readMirrorR2CacheConfig(db) : undefined,
    hint.targets?.length ? lookupAffectedPages(db, hint.targets, 200, mirror.bucket) : undefined,
  ]);
  const effective: MirrorMutationHint =
    latest?.overflow && site.initialized
      ? { scope: "full" }
      : { ...hint, paths: [...(hint.paths ?? []), ...(latest?.paths ?? [])] };
  if (deps && effective.scope === "deps") {
    if (previous) {
      const paths = pathsByKey(effective.paths ?? []);
      if (!paths.size) return null;
      return {
        scope: "deps",
        epoch: site.cacheEpoch,
        preloadedSite: site,
        r2Cache,
        pathsToWrite: [...paths.values()],
        baseKeys: previous.keys.filter((key) => !paths.has(key)),
        prevKeys: previous.keys,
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
  return planInventory(env, db, site, previous, effective, size, r2Cache);
}
