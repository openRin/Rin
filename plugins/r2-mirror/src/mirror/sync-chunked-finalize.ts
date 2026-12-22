import { type RinEnv, resolveMirrorBucket } from "@openrin/server";
import { type PageInputDepsEntry, syncPageInputDepsInR2 } from "@openrin/server/input-provenance";
import { findActiveJobByDedupeKey } from "@openrin/server/task-manager";
import { collectPurgeUrls } from "./paths.ts";
import type { PreparedMirrorPlan } from "./plan.ts";
import { runBounded } from "./render.ts";
import {
  clearMirrorDirty,
  deleteR2KeysBulk,
  listR2KeysByPrefix,
  purgeCloudflareZoneUrls,
  readMirrorManifest,
  writeMirrorManifest,
} from "./storage.ts";
import { finishMirrorTaskIfLive, isMirrorTaskSuperseded } from "./task-job-sync.ts";
import {
  type MirrorChunkReceipt,
  type MirrorJobPlan,
  mirrorJobChunkPrefix,
  mirrorJobFinalizeLockKey,
  mirrorJobPlanKey,
} from "./types.ts";

/**
 * Merge rendered/unchanged keys with base keys and any prior manifest keys whose
 * pages failed to render (and were not scheduled for deletion), returning sorted
 * unique R2 object keys.
 */
export function mergeMirrorKeys(
  baseKeys: readonly string[],
  writtenKeys: readonly string[],
  unchangedKeys: readonly string[],
  failedKeys: readonly string[],
  prevKeys: readonly string[],
  keysToDelete: readonly string[],
): string[] {
  const finalSet = new Set<string>([...baseKeys, ...writtenKeys, ...unchangedKeys]);
  if (failedKeys.length > 0 && prevKeys.length > 0) {
    const prevSet = new Set(prevKeys);
    const deleteSet = new Set(keysToDelete);
    for (const key of failedKeys) {
      if (prevSet.has(key) && !deleteSet.has(key)) {
        finalSet.add(key);
      }
    }
  }
  return [...finalSet].sort();
}

function mergeMirrorHashes(
  baseHashes: Readonly<Record<string, string>> | undefined,
  keysToDelete: readonly string[],
  updates: Readonly<Record<string, string>>,
): Record<string, string> {
  const next: Record<string, string> = { ...(baseHashes ?? {}) };
  for (const k of keysToDelete) delete next[k];
  Object.assign(next, updates);
  return next;
}

async function resolvePrevKeysForFailed(
  bucket: R2Bucket,
  plan: Pick<PreparedMirrorPlan, "scope" | "prevKeys">,
  failedKeys: readonly string[],
): Promise<readonly string[]> {
  if (failedKeys.length === 0) return [];
  if (plan.prevKeys !== undefined) return plan.prevKeys;
  // Incremental plans already carry prior keys in baseKeys; full plans with
  // omitted prevKeys (e.g., in-flight jobs or direct tests) fall back to R2.
  if (plan.scope !== "full") return [];
  return (await readMirrorManifest(bucket))?.keys ?? [];
}

async function finalizeMirrorManifestAndCleanup(
  bucket: R2Bucket,
  env: RinEnv,
  origin: string,
  plan: Pick<
    PreparedMirrorPlan,
    | "scope"
    | "epoch"
    | "pathsToWrite"
    | "keysToDelete"
    | "baseKeys"
    | "prevKeys"
    | "entryKeys"
    | "entryTags"
    | "pluginKeys"
    | "prevHashes"
  >,
  outcome: {
    startedAt: string;
    trackProgress: boolean;
    writtenKeys: readonly string[];
    unchangedKeys: readonly string[];
    failedKeys: readonly string[];
    hashes: Readonly<Record<string, string>>;
    depEntries?: readonly PageInputDepsEntry[];
    cleanupKeys?: readonly string[];
    taskJobId?: string;
    taskGeneration?: number;
  },
): Promise<{ deleted: number; purged: number; durationMs: number }> {
  await deleteR2KeysBulk(bucket, plan.keysToDelete);
  const deletedPaths = plan.keysToDelete.map((k) =>
    k === "index.html" ? "/" : k.endsWith("/index.html") ? `/${k.slice(0, -11)}` : `/${k}`,
  );
  if ((outcome.depEntries?.length ?? 0) > 0 || deletedPaths.length > 0) {
    await syncPageInputDepsInR2(bucket, outcome.depEntries ?? [], deletedPaths);
  }
  const prevKeys = await resolvePrevKeysForFailed(bucket, plan, outcome.failedKeys);
  const finalKeys = mergeMirrorKeys(
    plan.baseKeys,
    outcome.writtenKeys,
    outcome.unchangedKeys,
    outcome.failedKeys,
    prevKeys,
    plan.keysToDelete,
  );
  const finalHashes = mergeMirrorHashes(plan.prevHashes, plan.keysToDelete, outcome.hashes);
  await writeMirrorManifest(bucket, {
    epoch: plan.epoch,
    keys: finalKeys,
    entryKeys: plan.entryKeys,
    ...(plan.entryTags ? { entryTags: plan.entryTags } : {}),
    ...(plan.pluginKeys ? { pluginKeys: plan.pluginKeys } : {}),
    ...(Object.keys(finalHashes).length > 0 ? { hashes: finalHashes } : {}),
  });
  if (plan.scope === "full" && outcome.failedKeys.length === 0) {
    let supersededByNewer = false;
    if (env.DB) {
      const activeFull = await findActiveJobByDedupeKey(env.DB, "mirror:full");
      if (
        activeFull &&
        activeFull.status === "scheduled" &&
        (!outcome.taskJobId ||
          activeFull.id !== outcome.taskJobId ||
          (outcome.taskGeneration !== undefined && activeFull.generation > outcome.taskGeneration))
      ) {
        supersededByNewer = true;
      }
    }
    if (!supersededByNewer) {
      await clearMirrorDirty(bucket, outcome.startedAt);
    }
  }
  const purgeUrls = collectPurgeUrls(origin, [...outcome.writtenKeys, ...plan.keysToDelete]);
  const purged = await purgeCloudflareZoneUrls(env, purgeUrls);
  if (outcome.cleanupKeys && outcome.cleanupKeys.length > 0) {
    await deleteR2KeysBulk(bucket, outcome.cleanupKeys).catch(() => {});
  }
  const durationMs = Math.max(0, Date.now() - Date.parse(outcome.startedAt));
  if (outcome.taskJobId && env.DB) {
    const failedCount = outcome.failedKeys.length;
    await finishMirrorTaskIfLive(
      env.DB,
      outcome.taskJobId,
      outcome.taskGeneration,
      failedCount > 0 ? "failed" : "completed",
      {
        ...(failedCount > 0
          ? {
              error: `Failed to render ${failedCount} page(s): ${outcome.failedKeys.slice(0, 5).join(", ")}`,
            }
          : {}),
        metaPatch: {
          scope: plan.scope,
          written: outcome.writtenKeys.length,
          unchanged: outcome.unchangedKeys.length,
          deleted: plan.keysToDelete.length,
          purged,
          durationMs,
        },
      },
    );
  }
  return { deleted: plan.keysToDelete.length, purged, durationMs };
}

export async function finalizeSmallMirrorPlan(
  bucket: R2Bucket,
  env: RinEnv,
  origin: string,
  plan: PreparedMirrorPlan,
  writtenKeys: string[],
  options: {
    startedAt: string;
    trackProgress: boolean;
    unchangedKeys?: string[];
    failedKeys?: string[];
    hashes?: Record<string, string>;
    depEntries?: PageInputDepsEntry[];
    taskJobId?: string;
    taskGeneration?: number;
  },
): Promise<{ deleted: number; purged: number; durationMs: number }> {
  return finalizeMirrorManifestAndCleanup(bucket, env, origin, plan, {
    startedAt: options.startedAt,
    trackProgress: options.trackProgress,
    writtenKeys,
    unchangedKeys: options.unchangedKeys ?? [],
    failedKeys: options.failedKeys ?? [],
    hashes: options.hashes ?? {},
    depEntries: options.depEntries,
    taskJobId: options.taskJobId,
    taskGeneration: options.taskGeneration,
  });
}

export async function processMirrorFinalize(
  env: RinEnv,
  data: {
    jobId: string;
    origin: string;
    trackProgress?: boolean;
    taskJobId?: string;
    taskGeneration?: number;
  },
): Promise<void> {
  const mirror = resolveMirrorBucket(env);
  if (!mirror) return;

  const planKey = mirrorJobPlanKey(data.jobId);
  const obj = await mirror.bucket.get(planKey);
  if (!obj) return;
  const plan = JSON.parse(await obj.text()) as MirrorJobPlan;
  const resolvedTaskJobId = data.taskJobId ?? plan.taskJobId;
  const resolvedTaskGeneration = data.taskGeneration ?? plan.taskGeneration;
  if (await isMirrorTaskSuperseded(env.DB, resolvedTaskJobId, resolvedTaskGeneration)) {
    await deleteR2KeysBulk(mirror.bucket, [planKey, mirrorJobFinalizeLockKey(data.jobId)]).catch(
      () => {},
    );
    return;
  }

  let allWrittenKeys = [...plan.writtenKeys];
  let allUnchangedKeys: string[] = [];
  let allFailedKeys: string[] = [];
  const mergedHashes: Record<string, string> = {};
  const mergedDepEntries: PageInputDepsEntry[] = [];
  let receiptKeys: string[] = [];
  if (plan.totalChunks && plan.totalChunks > 0) {
    receiptKeys = await listR2KeysByPrefix(mirror.bucket, mirrorJobChunkPrefix(data.jobId));
    const receipts: MirrorChunkReceipt[] = [];
    await runBounded(receiptKeys, async (key) => {
      const rObj = await mirror.bucket.get(key);
      if (!rObj) return;
      try {
        const parsed = JSON.parse(await rObj.text()) as Partial<MirrorChunkReceipt>;
        if (Array.isArray(parsed.writtenKeys)) {
          receipts.push({
            chunkIndex: typeof parsed.chunkIndex === "number" ? parsed.chunkIndex : 0,
            writtenKeys: parsed.writtenKeys.filter((k): k is string => typeof k === "string"),
            ...(Array.isArray(parsed.unchangedKeys)
              ? {
                  unchangedKeys: parsed.unchangedKeys.filter(
                    (k): k is string => typeof k === "string",
                  ),
                }
              : {}),
            ...(Array.isArray(parsed.failedKeys)
              ? {
                  failedKeys: parsed.failedKeys.filter((k): k is string => typeof k === "string"),
                }
              : {}),
            ...(parsed.hashes && typeof parsed.hashes === "object"
              ? { hashes: parsed.hashes }
              : {}),
            ...(Array.isArray(parsed.depEntries)
              ? { depEntries: parsed.depEntries as PageInputDepsEntry[] }
              : {}),
            processed: typeof parsed.processed === "number" ? parsed.processed : 0,
          });
        }
      } catch {
        // Ignore malformed receipt
      }
    });
    receipts.sort((a, b) => a.chunkIndex - b.chunkIndex);
    for (const receipt of receipts) {
      allWrittenKeys.push(...receipt.writtenKeys);
      if (receipt.unchangedKeys) allUnchangedKeys.push(...receipt.unchangedKeys);
      if (receipt.failedKeys) allFailedKeys.push(...receipt.failedKeys);
      if (receipt.hashes) {
        for (const [k, v] of Object.entries(receipt.hashes)) {
          if (typeof v === "string") mergedHashes[k] = v;
        }
      }
      if (receipt.depEntries) {
        mergedDepEntries.push(...receipt.depEntries);
      }
    }
    allWrittenKeys = [...new Set(allWrittenKeys)];
    allUnchangedKeys = [...new Set(allUnchangedKeys)];
    allFailedKeys = [...new Set(allFailedKeys)];
  }

  const lockKey = mirrorJobFinalizeLockKey(data.jobId);
  await finalizeMirrorManifestAndCleanup(mirror.bucket, env, data.origin, plan, {
    startedAt: plan.startedAt,
    trackProgress: Boolean(data.trackProgress),
    writtenKeys: allWrittenKeys,
    unchangedKeys: allUnchangedKeys,
    failedKeys: allFailedKeys,
    hashes: mergedHashes,
    depEntries: mergedDepEntries,
    cleanupKeys: [planKey, lockKey, ...receiptKeys],
    taskJobId: resolvedTaskJobId,
    taskGeneration: resolvedTaskGeneration,
  });
}
