import { type RinEnv, resolveMirrorBucket } from "@openrin/server";
import {
  deletePageInputDeps,
  type PageInputDepsEntry,
  replacePageInputDeps,
} from "@openrin/server/input-provenance";
import { collectPurgeUrls, publicPathToR2Key } from "./paths.ts";
import { prepareMirrorPlan } from "./plan.ts";
import { renderPathToR2Detailed, runBounded } from "./render.ts";
import {
  clearMirrorDirty,
  deleteR2KeysBulk,
  purgeCloudflareZoneUrls,
  readMirrorR2CacheConfig,
  resolveMirrorDb,
  writeMirrorManifest,
} from "./storage.ts";
import { mergeMirrorKeys } from "./sync-chunked-finalize.ts";
import type { MirrorMutationHint, MirrorSyncResult } from "./types.ts";

export async function syncMirrorFull(
  env: RinEnv,
  origin: string,
  options?: { trackProgress?: boolean; startedAt?: string; d1Bookmark?: string },
): Promise<MirrorSyncResult> {
  const t0 = performance.now();
  const mirror = resolveMirrorBucket(env);
  if (!mirror) {
    return {
      ok: true,
      scope: "full",
      written: 0,
      deleted: 0,
      purged: 0,
      durationMs: 0,
      skipped: true,
    };
  }
  const startedAt = options?.startedAt ?? new Date().toISOString();
  let unchanged = 0;
  let failed = 0;
  const plan = await prepareMirrorPlan(env, { scope: "full" }, options?.d1Bookmark);
  if (!plan) {
    return {
      ok: true,
      scope: "full",
      written: 0,
      deleted: 0,
      purged: 0,
      durationMs: Math.round(performance.now() - t0),
      skipped: true,
    };
  }
  const prevHashes = plan.prevHashes ?? {};
  const r2Cache =
    plan.r2Cache ?? (await readMirrorR2CacheConfig(resolveMirrorDb(env.DB, options?.d1Bookmark)));
  const writtenKeys = new Set<string>();
  const unchangedKeys = new Set<string>();
  const failedKeys: string[] = [];
  const nextHashes: Record<string, string> = {};
  const depEntries: PageInputDepsEntry[] = [];
  await runBounded(plan.pathsToWrite, async (p) => {
    const targetKey = publicPathToR2Key(p);
    const result = await renderPathToR2Detailed(
      mirror.bucket,
      env,
      origin,
      p,
      options?.d1Bookmark,
      r2Cache,
      plan.preloadedSite,
      prevHashes[targetKey],
    );
    if (result.status === "written") {
      writtenKeys.add(result.key);
      if (result.hash) nextHashes[result.key] = result.hash;
      if (result.deps.length > 0) depEntries.push({ path: p, tags: result.deps });
    } else if (result.status === "unchanged") {
      unchangedKeys.add(result.key);
      unchanged += 1;
      if (result.hash) nextHashes[result.key] = result.hash;
      if (result.deps.length > 0) depEntries.push({ path: p, tags: result.deps });
    } else {
      failedKeys.push(result.key);
      failed += 1;
    }
  });
  const prevKeys = plan.prevKeys ?? [];
  const staleKeys = plan.keysToDelete;
  await deleteR2KeysBulk(mirror.bucket, staleKeys);
  if (env.DB) {
    if (depEntries.length > 0) await replacePageInputDeps(env.DB, depEntries);
    if (staleKeys.length > 0) {
      await deletePageInputDeps(
        env.DB,
        staleKeys.map((k) =>
          k === "index.html" ? "/" : k.endsWith("/index.html") ? `/${k.slice(0, -11)}` : `/${k}`,
        ),
      );
    }
  }
  if (failedKeys.length > 0) {
    for (const fk of failedKeys) {
      if (prevHashes[fk]) nextHashes[fk] = prevHashes[fk]!;
    }
  }
  await writeMirrorManifest(mirror.bucket, {
    epoch: plan.epoch,
    keys: mergeMirrorKeys(
      plan.baseKeys,
      [...writtenKeys],
      [...unchangedKeys],
      failedKeys,
      prevKeys,
      staleKeys,
    ),
    entryKeys: plan.entryKeys,
    ...(plan.entryTags ? { entryTags: plan.entryTags } : {}),
    ...(plan.pluginKeys ? { pluginKeys: plan.pluginKeys } : {}),
    hashes: nextHashes,
  });
  if (failedKeys.length === 0) {
    await clearMirrorDirty(mirror.bucket, startedAt);
  }
  const purgeUrls = collectPurgeUrls(origin, [...writtenKeys, ...staleKeys]);
  const purged = await purgeCloudflareZoneUrls(env, purgeUrls);
  return {
    ok: true,
    scope: "full",
    written: writtenKeys.size,
    unchanged,
    ...(failed > 0 ? { failed } : {}),
    deleted: staleKeys.length,
    purged,
    durationMs: Math.round(performance.now() - t0),
  };
}

export async function syncMirrorMutation(
  env: RinEnv,
  origin: string,
  hint: MirrorMutationHint,
  options?: { d1Bookmark?: string },
): Promise<MirrorSyncResult> {
  const t0 = performance.now();
  const mirror = resolveMirrorBucket(env);
  if (!mirror || hint.scope === "none") {
    return {
      ok: true,
      scope: hint.scope,
      written: 0,
      deleted: 0,
      purged: 0,
      durationMs: 0,
      skipped: true,
    };
  }
  if (hint.scope === "full") {
    return syncMirrorFull(env, origin, { d1Bookmark: options?.d1Bookmark });
  }
  const plan = await prepareMirrorPlan(env, hint, options?.d1Bookmark);
  if (!plan) {
    return {
      ok: true,
      scope: hint.scope,
      written: 0,
      deleted: 0,
      purged: 0,
      durationMs: 0,
      skipped: true,
    };
  }
  const startedAt = new Date().toISOString();
  const r2Cache =
    plan.r2Cache ?? (await readMirrorR2CacheConfig(resolveMirrorDb(env.DB, options?.d1Bookmark)));
  const prevHashes = plan.prevHashes ?? {};
  const nextHashes: Record<string, string> = { ...prevHashes };
  const writtenKeys: string[] = [];
  const unchangedKeys: string[] = [];
  const failedKeys: string[] = [];
  const depEntries: PageInputDepsEntry[] = [];
  await runBounded(plan.pathsToWrite, async (p) => {
    const targetKey = publicPathToR2Key(p);
    const result = await renderPathToR2Detailed(
      mirror.bucket,
      env,
      origin,
      p,
      options?.d1Bookmark,
      r2Cache,
      plan.preloadedSite,
      prevHashes[targetKey],
    );
    if (result.status === "written") {
      writtenKeys.push(result.key);
      if (result.hash) nextHashes[result.key] = result.hash;
      if (result.deps.length > 0) depEntries.push({ path: p, tags: result.deps });
    } else if (result.status === "unchanged") {
      unchangedKeys.push(result.key);
      if (result.hash) nextHashes[result.key] = result.hash;
      if (result.deps.length > 0) depEntries.push({ path: p, tags: result.deps });
    } else {
      failedKeys.push(result.key);
    }
  });
  for (const k of plan.keysToDelete) delete nextHashes[k];
  await deleteR2KeysBulk(mirror.bucket, plan.keysToDelete);
  if (env.DB) {
    if (depEntries.length > 0) await replacePageInputDeps(env.DB, depEntries);
    if (plan.keysToDelete.length > 0) {
      await deletePageInputDeps(
        env.DB,
        plan.keysToDelete.map((k) =>
          k === "index.html" ? "/" : k.endsWith("/index.html") ? `/${k.slice(0, -11)}` : `/${k}`,
        ),
      );
    }
  }
  await writeMirrorManifest(mirror.bucket, {
    epoch: plan.epoch,
    keys: mergeMirrorKeys(
      plan.baseKeys,
      writtenKeys,
      unchangedKeys,
      failedKeys,
      plan.prevKeys ?? [],
      plan.keysToDelete,
    ),
    entryKeys: plan.entryKeys,
    ...(plan.entryTags ? { entryTags: plan.entryTags } : {}),
    ...(plan.pluginKeys ? { pluginKeys: plan.pluginKeys } : {}),
    hashes: nextHashes,
  });
  if (plan.scope === "full" && failedKeys.length === 0) {
    await clearMirrorDirty(mirror.bucket, startedAt);
  }
  const purgeUrls = collectPurgeUrls(origin, [...writtenKeys, ...plan.keysToDelete]);
  const purged = await purgeCloudflareZoneUrls(env, purgeUrls);
  return {
    ok: true,
    scope: plan.scope === "full" ? "full" : hint.scope,
    written: writtenKeys.length,
    unchanged: unchangedKeys.length,
    ...(failedKeys.length > 0 ? { failed: failedKeys.length } : {}),
    deleted: plan.keysToDelete.length,
    purged,
    durationMs: Math.round(performance.now() - t0),
  };
}
