import { fetchSiteContextFast } from "@openrin/blog-core/fast-reader";
import type { PublicSiteConfig, R2CacheConfig } from "@openrin/contracts";
import type { RinEnv } from "@openrin/server";
import { resolveMirrorBucket } from "@openrin/server/bindings";
import { lookupAffectedPages } from "@openrin/server/input-provenance";
import { archivePaths, listedIn, loadInventory } from "./inventory.ts";
import {
  buildCorePaths,
  buildMomentsPaths,
  entryToLocalizedPaths,
  normalizeMirrorPath,
  publicPathToR2Key,
} from "./paths.ts";
import { pluginInventory } from "./plugin-inventory.ts";
import {
  readDepsSnapshot,
  readMirrorManifest,
  readMirrorR2CacheConfig,
  resolveMirrorDb,
} from "./storage.ts";
import type { MirrorJobPlan, MirrorManifest, MirrorMutationHint } from "./types.ts";

export function isGlobalStructure(table: string) {
  return table === "site_settings" || table.startsWith("setting:");
}

export const MIRROR_FULL_ENTRIES_CHUNK_SIZE = 2000;

export interface PreparedMirrorPlan
  extends Pick<
    MirrorJobPlan,
    | "resetDeps"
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
  depsByPath?: Record<string, string[]>;
  prevAssetsHash?: string;
}

function lookupDirectTargetsInSnapshot(
  byPath: Record<string, string[]>,
  targets: readonly string[],
  limit: number,
): { paths: string[]; overflow: boolean; complete: boolean } {
  const cleanTags = [...new Set(targets.map((t) => t.trim()).filter(Boolean))];
  if (cleanTags.length === 0) return { paths: [], overflow: false, complete: true };
  const tagSet = new Set(cleanTags);
  const matchedSet = new Set<string>();
  const directHitTags = new Set<string>();
  for (const [path, pathTags] of Object.entries(byPath)) {
    let hit = false;
    for (const tag of pathTags) {
      if (tagSet.has(tag)) {
        directHitTags.add(tag);
        hit = true;
      }
    }
    if (hit) {
      matchedSet.add(path);
      if (matchedSet.size > limit) return { paths: [], overflow: true, complete: true };
    }
  }
  return {
    paths: [...matchedSet],
    overflow: false,
    complete: directHitTags.size === cleanTags.length,
  };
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
  const [rows, plugins] = await Promise.all([
    loadInventory(db, site, size, targets, cache),
    pluginInventory(env, db, site, previous?.pluginKeys),
  ]);
  const { enabledLocales, defaultLocale } = site.i18n;
  const { entries, modules } = rows;
  const paths: string[] = [];
  const detailPaths: string[] = [];
  const previousKeys = new Set(previous?.keys);
  const inferred: number[] = [];
  const entryKeys: Record<string, string[]> = {};
  for (const entry of entries) {
    const localized = entryToLocalizedPaths(entry, site);
    const keys = localized.map(publicPathToR2Key);
    entryKeys[entry.id] = keys;
    detailPaths.push(...localized);
    const target = `entry:${entry.id}`;
    if (
      reconcile &&
      !targets.has(target) &&
      keys.some(
        (key) =>
          affected.has(key) ||
          !previousKeys.has(key) ||
          (previous.entryKeys && !previous.entryKeys[entry.id]?.includes(key)),
      )
    ) {
      targets.add(target);
      if (entry.type === "post" && entry.listed) inferred.push(entry.id);
    }
    if (targets.has(target)) for (const key of keys) affected.add(key);
  }
  if (modules.tags && inferred.length) {
    const tags = await db
      .prepare(
        "SELECT DISTINCT tag_id FROM entry_tags WHERE entry_id IN (SELECT value FROM json_each(?))",
      )
      .bind(JSON.stringify(inferred))
      .all<{ tag_id: number }>();
    for (const tag of tags.results) targets.add(`tag:${tag.tag_id}`);
  }
  for (const locale of enabledLocales) {
    const count = entries.filter((entry) => listedIn(entry, locale, site)).length;
    paths.push(...buildCorePaths([locale], defaultLocale, count, site.pageSize, modules));
    paths.push(...archivePaths(rows, site, targets, affected, locale));
  }
  if (modules.moments)
    paths.push(...buildMomentsPaths(enabledLocales, defaultLocale, rows.moments));
  const byKey = pathsByKey(paths.concat(detailPaths, plugins.paths));
  const { baseKeys, pluginKeys } = plugins;
  const active = new Set([...byKey.keys(), ...baseKeys]);
  const prevKeys = previous?.keys ?? [];
  const keysToDelete = [...new Set(prevKeys.filter((key) => !active.has(key)))];
  if (reconcile) {
    for (const key of byKey.keys()) {
      if (previousKeys.has(key) && !affected.has(key)) {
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
    prevAssetsHash: previous?.assetsHash,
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
  const [previous, site, r2Cache, depsSnap] = await Promise.all([
    readMirrorManifest(mirror.bucket),
    fetchSiteContextFast(db),
    deps ? readMirrorR2CacheConfig(db) : undefined,
    readDepsSnapshot(mirror.bucket),
  ]);
  const indexed = depsSnap.state;
  let latest: Awaited<ReturnType<typeof lookupAffectedPages>> | undefined;
  if (depsSnap.state === "valid" && hint.targets?.length) {
    const direct = lookupDirectTargetsInSnapshot(depsSnap.byPath, hint.targets, 200);
    latest = direct.complete
      ? { paths: direct.paths, overflow: direct.overflow, hasIndex: true }
      : await lookupAffectedPages(db, hint.targets, 200, mirror.bucket);
  }
  const effective: MirrorMutationHint =
    (latest?.overflow || indexed !== "valid" || !previous?.keys.length) && site.initialized
      ? { scope: "full" }
      : { ...hint, paths: [...(hint.paths ?? []), ...(latest?.paths ?? [])] };
  const localizedLists =
    !site.i18n.showUntranslatedInList && hint.targets?.includes("entries:list");
  if (deps && !localizedLists && effective.scope === "deps") {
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
        prevAssetsHash: previous.assetsHash,
        keysToDelete: [],
        prevHashes: previous.hashes,
        pluginKeys: previous.pluginKeys,
        entryKeys: previous.entryKeys ?? {},
        ...(depsSnap.state === "valid" ? { depsByPath: depsSnap.byPath } : {}),
      };
    }
    if (!site.initialized) return null;
  }
  if (hint.scope !== "full" && !site.initialized) return null;
  const size = Math.max(1, Math.trunc(options?.entriesChunkSize ?? MIRROR_FULL_ENTRIES_CHUNK_SIZE));
  const plan = await planInventory(env, db, site, previous, effective, size, r2Cache);
  if (depsSnap.state === "valid") plan.depsByPath = depsSnap.byPath;
  if (indexed !== "valid") plan.resetDeps = true;
  return plan;
}
