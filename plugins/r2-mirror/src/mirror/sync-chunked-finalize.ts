import { type RinEnv, resolveMirrorBucket } from "@openrin/server";
import { collectPurgeUrls } from "./paths.ts";
import type { PreparedMirrorPlan } from "./plan.ts";
import { runBounded } from "./render.ts";
import {
  clearMirrorDirty,
  deleteR2KeysBulk,
  listR2KeysByPrefix,
  purgeCloudflareZoneUrls,
  writeMirrorManifest,
  writeMirrorSyncProgress,
} from "./storage.ts";
import {
  type MirrorChunkReceipt,
  type MirrorJobPlan,
  mirrorJobChunkPrefix,
  mirrorJobFinalizeLockKey,
  mirrorJobPlanKey,
} from "./types.ts";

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
  },
): Promise<{ deleted: number; purged: number; durationMs: number }> {
  const unchangedKeys = options.unchangedKeys ?? [];
  const failedKeys = options.failedKeys ?? [];
  await deleteR2KeysBulk(bucket, plan.keysToDelete);
  const finalKeys = [...new Set([...plan.baseKeys, ...writtenKeys, ...unchangedKeys])];
  const finalHashes = mergeMirrorHashes(plan.prevHashes, plan.keysToDelete, options.hashes ?? {});
  await writeMirrorManifest(bucket, {
    epoch: plan.epoch,
    keys: finalKeys,
    entryKeys: plan.entryKeys,
    ...(plan.entryTags ? { entryTags: plan.entryTags } : {}),
    ...(plan.pluginKeys ? { pluginKeys: plan.pluginKeys } : {}),
    ...(Object.keys(finalHashes).length > 0 ? { hashes: finalHashes } : {}),
  });
  if (plan.scope === "full" && failedKeys.length === 0) {
    await clearMirrorDirty(bucket, options.startedAt);
  }
  const purgeUrls = collectPurgeUrls(origin, [...writtenKeys, ...plan.keysToDelete]);
  const purged = await purgeCloudflareZoneUrls(env, purgeUrls);
  const durationMs = Math.max(0, Date.now() - Date.parse(options.startedAt));
  if (options.trackProgress) {
    const now = new Date().toISOString();
    await writeMirrorSyncProgress(bucket, {
      status: failedKeys.length > 0 ? "failed" : "completed",
      total: plan.pathsToWrite.length,
      completed: plan.pathsToWrite.length,
      written: writtenKeys.length,
      deleted: plan.keysToDelete.length,
      purged,
      startedAt: options.startedAt,
      updatedAt: now,
      finishedAt: now,
      durationMs,
      ...(failedKeys.length > 0
        ? {
            error: `Failed to render ${failedKeys.length} page(s): ${failedKeys.slice(0, 5).join(", ")}`,
          }
        : {}),
    }).catch(() => {});
  }
  return { deleted: plan.keysToDelete.length, purged, durationMs };
}

export async function processMirrorFinalize(
  env: RinEnv,
  data: { jobId: string; origin: string; trackProgress?: boolean },
): Promise<void> {
  const mirror = resolveMirrorBucket(env);
  if (!mirror) return;

  const planKey = mirrorJobPlanKey(data.jobId);
  const obj = await mirror.bucket.get(planKey);
  if (!obj) return;
  const plan = JSON.parse(await obj.text()) as MirrorJobPlan;

  let allWrittenKeys = [...plan.writtenKeys];
  let allUnchangedKeys: string[] = [];
  let allFailedKeys: string[] = [];
  const mergedHashes: Record<string, string> = {};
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
    }
    allWrittenKeys = [...new Set(allWrittenKeys)];
    allUnchangedKeys = [...new Set(allUnchangedKeys)];
    allFailedKeys = [...new Set(allFailedKeys)];
  }

  await deleteR2KeysBulk(mirror.bucket, plan.keysToDelete);

  const finalKeys = [...new Set([...plan.baseKeys, ...allWrittenKeys, ...allUnchangedKeys])];
  const finalHashes = mergeMirrorHashes(plan.prevHashes, plan.keysToDelete, mergedHashes);
  await writeMirrorManifest(mirror.bucket, {
    epoch: plan.epoch,
    keys: finalKeys,
    entryKeys: plan.entryKeys,
    ...(plan.entryTags ? { entryTags: plan.entryTags } : {}),
    ...(plan.pluginKeys ? { pluginKeys: plan.pluginKeys } : {}),
    ...(Object.keys(finalHashes).length > 0 ? { hashes: finalHashes } : {}),
  });
  if (plan.scope === "full" && allFailedKeys.length === 0) {
    await clearMirrorDirty(mirror.bucket, plan.startedAt);
  }

  const purgeUrls = collectPurgeUrls(data.origin, [...allWrittenKeys, ...plan.keysToDelete]);
  const purged = await purgeCloudflareZoneUrls(env, purgeUrls);

  const lockKey = mirrorJobFinalizeLockKey(data.jobId);
  await deleteR2KeysBulk(mirror.bucket, [planKey, lockKey, ...receiptKeys]).catch(() => {});

  if (data.trackProgress) {
    const now = new Date().toISOString();
    await writeMirrorSyncProgress(mirror.bucket, {
      status: allFailedKeys.length > 0 ? "failed" : "completed",
      total: plan.pathsToWrite.length,
      completed: plan.pathsToWrite.length,
      written: allWrittenKeys.length,
      deleted: plan.keysToDelete.length,
      purged,
      startedAt: plan.startedAt,
      updatedAt: now,
      finishedAt: now,
      durationMs: Math.max(0, Date.now() - Date.parse(plan.startedAt)),
      ...(allFailedKeys.length > 0
        ? {
            error: `Failed to render ${allFailedKeys.length} page(s): ${allFailedKeys.slice(0, 5).join(", ")}`,
          }
        : {}),
    }).catch(() => {});
  }
}
