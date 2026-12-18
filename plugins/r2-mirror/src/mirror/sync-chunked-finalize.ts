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

export async function finalizeSmallMirrorPlan(
  bucket: R2Bucket,
  env: RinEnv,
  origin: string,
  plan: PreparedMirrorPlan,
  writtenKeys: string[],
  options: { startedAt: string; trackProgress: boolean },
): Promise<{ deleted: number; purged: number; durationMs: number }> {
  await deleteR2KeysBulk(bucket, plan.keysToDelete);
  const finalKeys = [...new Set([...plan.baseKeys, ...writtenKeys])];
  await writeMirrorManifest(bucket, {
    epoch: plan.epoch,
    keys: finalKeys,
    entryKeys: plan.entryKeys,
  });
  if (plan.scope === "full") {
    await clearMirrorDirty(bucket, options.startedAt);
  }
  const purgeUrls = collectPurgeUrls(origin, [...writtenKeys, ...plan.keysToDelete]);
  const purged = await purgeCloudflareZoneUrls(env, purgeUrls);
  const durationMs = Math.max(0, Date.now() - Date.parse(options.startedAt));
  if (options.trackProgress) {
    const now = new Date().toISOString();
    await writeMirrorSyncProgress(bucket, {
      status: "completed",
      total: plan.pathsToWrite.length,
      completed: plan.pathsToWrite.length,
      written: writtenKeys.length,
      deleted: plan.keysToDelete.length,
      purged,
      startedAt: options.startedAt,
      updatedAt: now,
      finishedAt: now,
      durationMs,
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
    }
    allWrittenKeys = [...new Set(allWrittenKeys)];
  }

  await deleteR2KeysBulk(mirror.bucket, plan.keysToDelete);

  const finalKeys = [...new Set([...plan.baseKeys, ...allWrittenKeys])];
  await writeMirrorManifest(mirror.bucket, {
    epoch: plan.epoch,
    keys: finalKeys,
    entryKeys: plan.entryKeys,
  });
  if (plan.scope === "full") {
    await clearMirrorDirty(mirror.bucket, plan.startedAt);
  }

  const purgeUrls = collectPurgeUrls(data.origin, [...allWrittenKeys, ...plan.keysToDelete]);
  const purged = await purgeCloudflareZoneUrls(env, purgeUrls);

  const lockKey = mirrorJobFinalizeLockKey(data.jobId);
  await deleteR2KeysBulk(mirror.bucket, [planKey, lockKey, ...receiptKeys]).catch(() => {});

  if (data.trackProgress) {
    const now = new Date().toISOString();
    await writeMirrorSyncProgress(mirror.bucket, {
      status: "completed",
      total: plan.pathsToWrite.length,
      completed: plan.pathsToWrite.length,
      written: allWrittenKeys.length,
      deleted: plan.keysToDelete.length,
      purged,
      startedAt: plan.startedAt,
      updatedAt: now,
      finishedAt: now,
      durationMs: Math.max(0, Date.now() - Date.parse(plan.startedAt)),
    }).catch(() => {});
  }
}
