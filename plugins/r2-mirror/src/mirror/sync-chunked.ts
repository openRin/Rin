import { type RinEnv, resolveMirrorBucket, resolveTaskQueue } from "@openrin/server";
import { collectPurgeUrls } from "./paths.ts";
import { prepareMirrorPlan } from "./plan.ts";
import { renderBatchToR2 } from "./render.ts";
import {
  listR2KeysByPrefix,
  purgeCloudflareZoneUrls,
  readMirrorR2CacheConfig,
  resolveMirrorDb,
  writeMirrorSyncProgress,
  writeMirrorSyncProgressIfAdvancing,
} from "./storage.ts";
import { finalizeSmallMirrorPlan } from "./sync-chunked-finalize.ts";
import {
  MIRROR_BATCH_SIZE,
  type MirrorChunkReceipt,
  type MirrorJobPlan,
  type MirrorMutationHint,
  type MirrorRenderBatchPayload,
  mirrorJobChunkKey,
  mirrorJobChunkPrefix,
  mirrorJobFinalizeLockKey,
  mirrorJobPlanKey,
} from "./types.ts";

export { processMirrorFinalize } from "./sync-chunked-finalize.ts";

const QUEUE_SEND_BATCH_LIMIT = 100;

async function sendQueueMessages(
  binding: Queue<unknown>,
  messages: Array<{ body: unknown }>,
): Promise<void> {
  if (typeof binding.sendBatch === "function") {
    for (let i = 0; i < messages.length; i += QUEUE_SEND_BATCH_LIMIT) {
      await binding.sendBatch(messages.slice(i, i + QUEUE_SEND_BATCH_LIMIT));
    }
    return;
  }
  await Promise.all(messages.map((m) => binding.send(m.body)));
}

export async function dispatchMirrorSyncChunked(
  env: RinEnv,
  origin: string,
  hint: MirrorMutationHint,
  options?: { trackProgress?: boolean; startedAt?: string; d1Bookmark?: string },
): Promise<{ queued: boolean; written: number }> {
  const mirror = resolveMirrorBucket(env);
  const plan = await prepareMirrorPlan(env, hint, options?.d1Bookmark);
  if (!mirror || !plan) {
    return { queued: false, written: 0 };
  }
  const startedAt = options?.startedAt ?? new Date().toISOString();
  const trackProgress = Boolean(options?.trackProgress);
  const r2Cache = await readMirrorR2CacheConfig(resolveMirrorDb(env.DB, options?.d1Bookmark));

  if (plan.pathsToWrite.length <= MIRROR_BATCH_SIZE) {
    const writtenKeys = await renderBatchToR2(
      mirror.bucket,
      env,
      origin,
      plan.pathsToWrite,
      options?.d1Bookmark,
      r2Cache,
    );
    await finalizeSmallMirrorPlan(mirror.bucket, env, origin, plan, writtenKeys, {
      startedAt,
      trackProgress,
    });
    return { queued: false, written: writtenKeys.length };
  }

  const queue = resolveTaskQueue(env);
  if (!queue) {
    throw new Error("TASK_QUEUE is required for chunked mirror sync");
  }

  const shouldRenderFirstBatchNow = !trackProgress && plan.scope !== "full";
  const initialWritten = shouldRenderFirstBatchNow
    ? await renderBatchToR2(
        mirror.bucket,
        env,
        origin,
        plan.pathsToWrite.slice(0, MIRROR_BATCH_SIZE),
        options?.d1Bookmark,
        r2Cache,
      )
    : [];
  if (initialWritten.length > 0) {
    await purgeCloudflareZoneUrls(env, collectPurgeUrls(origin, initialWritten)).catch(() => 0);
  }
  const initialOffset = shouldRenderFirstBatchNow ? MIRROR_BATCH_SIZE : 0;
  const remainingPaths = plan.pathsToWrite.slice(initialOffset);
  const chunks: string[][] = [];
  for (let i = 0; i < remainingPaths.length; i += MIRROR_BATCH_SIZE) {
    chunks.push(remainingPaths.slice(i, i + MIRROR_BATCH_SIZE));
  }
  const totalChunks = chunks.length;

  const jobId = crypto.randomUUID();
  const jobPlan: MirrorJobPlan = {
    jobId,
    scope: plan.scope,
    startedAt,
    epoch: plan.epoch,
    pathsToWrite: plan.pathsToWrite,
    keysToDelete: plan.keysToDelete,
    writtenKeys: initialWritten,
    baseKeys: plan.baseKeys,
    entryKeys: plan.entryKeys,
    r2Cache,
    totalChunks,
    totalPaths: plan.pathsToWrite.length,
    initialWrittenCount: initialWritten.length,
  };
  await mirror.bucket.put(mirrorJobPlanKey(jobId), JSON.stringify(jobPlan), {
    httpMetadata: { contentType: "application/json", cacheControl: "no-store" },
  });
  if (trackProgress) {
    await writeMirrorSyncProgress(mirror.bucket, {
      status: "running",
      total: plan.pathsToWrite.length,
      completed: initialOffset,
      written: initialWritten.length,
      deleted: 0,
      purged: 0,
      startedAt,
      updatedAt: new Date().toISOString(),
      finishedAt: null,
      durationMs: null,
    }).catch(() => {});
  }

  const messages = chunks.map((chunkPaths, chunkIndex) => ({
    body: {
      type: "mirror:render-batch",
      data: {
        jobId,
        origin,
        chunkIndex,
        totalChunks,
        paths: chunkPaths,
        totalPaths: plan.pathsToWrite.length,
        initialOffset,
        startedAt,
        d1Bookmark: options?.d1Bookmark,
        r2Cache,
        trackProgress,
      },
    },
  }));
  await sendQueueMessages(queue.binding, messages);
  return { queued: true, written: initialWritten.length };
}

export async function processMirrorRenderBatch(
  env: RinEnv,
  data: MirrorRenderBatchPayload,
): Promise<void> {
  const mirror = resolveMirrorBucket(env);
  const queue = resolveTaskQueue(env);
  if (!mirror || !queue) return;

  if (Array.isArray(data.paths) && typeof data.chunkIndex === "number") {
    const batchWritten = await renderBatchToR2(
      mirror.bucket,
      env,
      data.origin,
      data.paths,
      data.d1Bookmark,
      data.r2Cache,
    );
    const receipt: MirrorChunkReceipt = {
      chunkIndex: data.chunkIndex,
      writtenKeys: batchWritten,
      processed: data.paths.length,
    };
    await mirror.bucket.put(
      mirrorJobChunkKey(data.jobId, data.chunkIndex),
      JSON.stringify(receipt),
      {
        httpMetadata: { contentType: "application/json", cacheControl: "no-store" },
      },
    );

    const receiptKeys = await listR2KeysByPrefix(mirror.bucket, mirrorJobChunkPrefix(data.jobId));
    const doneChunks = receiptKeys.length;
    const totalChunks = Math.max(1, data.totalChunks ?? 1);

    if (data.trackProgress && doneChunks < totalChunks) {
      const totalPaths = data.totalPaths ?? totalChunks * MIRROR_BATCH_SIZE;
      const initialOffset = data.initialOffset ?? 0;
      const completed = Math.min(totalPaths, initialOffset + doneChunks * MIRROR_BATCH_SIZE);
      await writeMirrorSyncProgressIfAdvancing(mirror.bucket, {
        status: "running",
        total: totalPaths,
        completed,
        written: completed,
        deleted: 0,
        purged: 0,
        startedAt: data.startedAt ?? new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        finishedAt: null,
        durationMs: null,
      }).catch(() => {});
    }

    if (doneChunks >= totalChunks) {
      const lockKey = mirrorJobFinalizeLockKey(data.jobId);
      const claimed = await mirror.bucket.put(lockKey, "1", {
        httpMetadata: { contentType: "text/plain", cacheControl: "no-store" },
        onlyIf: { etagDoesNotMatch: "*" },
      });
      if (claimed !== null) {
        try {
          await queue.binding.send({
            type: "mirror:finalize",
            data: {
              jobId: data.jobId,
              origin: data.origin,
              trackProgress: data.trackProgress,
            },
          });
        } catch (err) {
          await mirror.bucket.delete(lockKey).catch(() => {});
          throw err;
        }
      }
    }
    return;
  }

  // Legacy sequential offset payload compatibility
  const planKey = mirrorJobPlanKey(data.jobId);
  const obj = await mirror.bucket.get(planKey);
  if (!obj) return;
  const plan = JSON.parse(await obj.text()) as MirrorJobPlan;

  const offset = Math.max(0, data.offset ?? 0);
  const batchPaths = plan.pathsToWrite.slice(offset, offset + MIRROR_BATCH_SIZE);
  const batchWritten = await renderBatchToR2(
    mirror.bucket,
    env,
    data.origin,
    batchPaths,
    data.d1Bookmark,
    plan.r2Cache,
  );
  plan.writtenKeys.push(...batchWritten);

  await mirror.bucket.put(planKey, JSON.stringify(plan), {
    httpMetadata: { contentType: "application/json", cacheControl: "no-store" },
  });

  const nextOffset = offset + batchPaths.length;
  if (data.trackProgress) {
    await writeMirrorSyncProgress(mirror.bucket, {
      status: "running",
      total: plan.pathsToWrite.length,
      completed: Math.min(nextOffset, plan.pathsToWrite.length),
      written: plan.writtenKeys.length,
      deleted: 0,
      purged: 0,
      startedAt: plan.startedAt,
      updatedAt: new Date().toISOString(),
      finishedAt: null,
      durationMs: null,
    }).catch(() => {});
  }

  if (nextOffset < plan.pathsToWrite.length) {
    await queue.binding.send({
      type: "mirror:render-batch",
      data: {
        jobId: data.jobId,
        origin: data.origin,
        offset: nextOffset,
        d1Bookmark: data.d1Bookmark,
        trackProgress: data.trackProgress,
      },
    });
  } else {
    await queue.binding.send({
      type: "mirror:finalize",
      data: {
        jobId: data.jobId,
        origin: data.origin,
        trackProgress: data.trackProgress,
      },
    });
  }
}
