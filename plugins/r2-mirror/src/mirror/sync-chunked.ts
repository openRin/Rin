import { type RinEnv, resolveMirrorBucket, resolveTaskQueue } from "@openrin/server";
import { AppError } from "@openrin/server/errors";
import { collectPurgeUrls } from "./paths.ts";
import { prepareMirrorPlan } from "./plan.ts";
import { isR2RateLimitError, putR2WithRetry } from "./r2-retry.ts";
import { renderBatchToR2 } from "./render.ts";
import {
  listR2KeysByPrefix,
  purgeCloudflareZoneUrls,
  readMirrorR2CacheConfig,
  resolveMirrorDb,
  writeMirrorSyncProgress,
  writeMirrorSyncProgressIfAdvancing,
} from "./storage.ts";
import { finalizeSmallMirrorPlan, processMirrorFinalize } from "./sync-chunked-finalize.ts";
import {
  type MirrorChunkReceipt,
  type MirrorJobPlan,
  type MirrorMutationHint,
  type MirrorRenderBatchPayload,
  mirrorJobChunkKey,
  mirrorJobChunkPrefix,
  mirrorJobFinalizeLockKey,
  mirrorJobPlanKey,
  resolveMirrorBatchSize,
} from "./types.ts";

export { processMirrorFinalize } from "./sync-chunked-finalize.ts";

const QUEUE_SEND_BATCH_LIMIT = 100;
const QUEUE_SINGLE_CONCURRENCY = 4;
const DEFAULT_QUEUE_RETRY_DELAY_MS = 250;

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface FinalizeLockRetryOptions {
  baseDelayMs?: number;
  maxDelayMs?: number;
  sleepFn?: (ms: number) => Promise<void>;
  randomFn?: () => number;
}

const FINALIZE_LOCK_OPTIONS = {
  httpMetadata: { contentType: "text/plain", cacheControl: "no-store" },
  onlyIf: { etagDoesNotMatch: "*" },
};

async function waitFinalizeLockBackoff(retryOptions?: FinalizeLockRetryOptions): Promise<void> {
  const minMs = retryOptions?.baseDelayMs ?? 200;
  const maxMs = retryOptions?.maxDelayMs ?? Math.max(minMs, 400);
  const random = (retryOptions?.randomFn ?? Math.random)();
  const delay = Math.round(minMs + Math.max(0, maxMs - minMs) * random);
  if (retryOptions?.sleepFn) {
    await retryOptions.sleepFn(delay);
    return;
  }
  await sleep(delay);
}

export async function claimFinalizeLock(
  bucket: R2Bucket,
  lockKey: string,
  retryOptions?: FinalizeLockRetryOptions,
): Promise<boolean> {
  if (await bucket.head(lockKey).catch(() => null)) {
    return false;
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const claimed = await bucket.put(lockKey, "1", FINALIZE_LOCK_OPTIONS);
      return claimed !== null;
    } catch (err) {
      if (!isR2RateLimitError(err)) {
        throw err;
      }
      await waitFinalizeLockBackoff(retryOptions);
      if (await bucket.head(lockKey).catch(() => null)) {
        return false;
      }
      if (attempt === 1) {
        throw err;
      }
    }
  }
  return false;
}

async function sendSingleWithRetry(
  binding: Queue<unknown>,
  body: unknown,
  retryDelayMs: number,
): Promise<void> {
  try {
    await binding.send(body);
  } catch {
    await sleep(retryDelayMs);
    await binding.send(body);
  }
}

async function sendSinglesBounded(
  binding: Queue<unknown>,
  messages: ReadonlyArray<{ body: unknown }>,
  retryDelayMs: number,
): Promise<void> {
  let idx = 0;
  const workers = Array.from(
    { length: Math.min(QUEUE_SINGLE_CONCURRENCY, messages.length) },
    async () => {
      while (idx < messages.length) {
        const msg = messages[idx++]!;
        await sendSingleWithRetry(binding, msg.body, retryDelayMs);
      }
    },
  );
  await Promise.all(workers);
}

async function sendQueueMessages(
  binding: Queue<unknown>,
  messages: Array<{ body: unknown }>,
  retryDelayMs = DEFAULT_QUEUE_RETRY_DELAY_MS,
): Promise<void> {
  for (let i = 0; i < messages.length; i += QUEUE_SEND_BATCH_LIMIT) {
    const slice = messages.slice(i, i + QUEUE_SEND_BATCH_LIMIT);
    if (typeof binding.sendBatch === "function") {
      let sent = false;
      try {
        await binding.sendBatch(slice);
        sent = true;
      } catch {
        await sleep(retryDelayMs);
        try {
          await binding.sendBatch(slice);
          sent = true;
        } catch {
          // Fall back to individual send() calls below.
        }
      }
      if (!sent) {
        await sendSinglesBounded(binding, slice, retryDelayMs);
      }
      continue;
    }
    await sendSinglesBounded(binding, slice, retryDelayMs);
  }
}

export async function dispatchMirrorSyncChunked(
  env: RinEnv,
  origin: string,
  hint: MirrorMutationHint,
  options?: {
    trackProgress?: boolean;
    startedAt?: string;
    d1Bookmark?: string;
    retryDelayMs?: number;
  },
): Promise<{
  queued: boolean;
  written: number;
  total?: number;
  deleted?: number;
  purged?: number;
  durationMs?: number;
}> {
  const mirror = resolveMirrorBucket(env);
  const plan = await prepareMirrorPlan(env, hint, options?.d1Bookmark);
  if (!mirror || !plan) {
    return { queued: false, written: 0, total: 0, deleted: 0, purged: 0, durationMs: 0 };
  }
  const startedAt = options?.startedAt ?? new Date().toISOString();
  const trackProgress = Boolean(options?.trackProgress);
  const batchSize = resolveMirrorBatchSize(env);
  const r2Cache = await readMirrorR2CacheConfig(resolveMirrorDb(env.DB, options?.d1Bookmark));

  if (plan.pathsToWrite.length <= batchSize) {
    const writtenKeys = await renderBatchToR2(
      mirror.bucket,
      env,
      origin,
      plan.pathsToWrite,
      options?.d1Bookmark,
      r2Cache,
    );
    const finalized = await finalizeSmallMirrorPlan(mirror.bucket, env, origin, plan, writtenKeys, {
      startedAt,
      trackProgress,
    });
    return {
      queued: false,
      written: writtenKeys.length,
      total: plan.pathsToWrite.length,
      deleted: finalized.deleted,
      purged: finalized.purged,
      durationMs: finalized.durationMs,
    };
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
        plan.pathsToWrite.slice(0, batchSize),
        options?.d1Bookmark,
        r2Cache,
      )
    : [];
  if (initialWritten.length > 0) {
    await purgeCloudflareZoneUrls(env, collectPurgeUrls(origin, initialWritten)).catch(() => 0);
  }
  const initialOffset = shouldRenderFirstBatchNow ? batchSize : 0;
  const remainingPaths = plan.pathsToWrite.slice(initialOffset);
  const chunks: string[][] = [];
  for (let i = 0; i < remainingPaths.length; i += batchSize) {
    chunks.push(remainingPaths.slice(i, i + batchSize));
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
  await putR2WithRetry(mirror.bucket, mirrorJobPlanKey(jobId), JSON.stringify(jobPlan), {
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
  try {
    await sendQueueMessages(queue.binding, messages, options?.retryDelayMs);
  } catch (err) {
    const message = err instanceof Error ? err.message || err.name : String(err);
    console.error("[mirror] Failed to enqueue mirror render batches:", message, err);
    await mirror.bucket.delete(mirrorJobPlanKey(jobId)).catch(() => {});
    if (trackProgress) {
      const now = new Date().toISOString();
      await writeMirrorSyncProgress(mirror.bucket, {
        status: "failed",
        total: plan.pathsToWrite.length,
        completed: initialOffset,
        written: initialWritten.length,
        deleted: 0,
        purged: 0,
        startedAt,
        updatedAt: now,
        finishedAt: now,
        durationMs: Math.max(0, Date.now() - Date.parse(startedAt)),
        error: `Failed to enqueue background sync: ${message}`,
      }).catch(() => {});
    }
    throw AppError.raw("BAD_GATEWAY", 502, `Failed to enqueue background sync: ${message}`);
  }
  return { queued: true, written: initialWritten.length, total: plan.pathsToWrite.length };
}

export async function processMirrorRenderBatch(
  env: RinEnv,
  data: MirrorRenderBatchPayload,
): Promise<void> {
  const mirror = resolveMirrorBucket(env);
  if (!mirror) return;
  const batchSize = resolveMirrorBatchSize(env);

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
    await putR2WithRetry(
      mirror.bucket,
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
      const totalPaths = data.totalPaths ?? totalChunks * batchSize;
      const initialOffset = data.initialOffset ?? 0;
      const completed = Math.min(totalPaths, initialOffset + doneChunks * batchSize);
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
      const claimed = await claimFinalizeLock(mirror.bucket, lockKey);
      if (claimed) {
        try {
          await processMirrorFinalize(env, {
            jobId: data.jobId,
            origin: data.origin,
            trackProgress: data.trackProgress,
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
  const queue = resolveTaskQueue(env);
  if (!queue) return;
  const planKey = mirrorJobPlanKey(data.jobId);
  const obj = await mirror.bucket.get(planKey);
  if (!obj) return;
  const plan = JSON.parse(await obj.text()) as MirrorJobPlan;

  const offset = Math.max(0, data.offset ?? 0);
  const batchPaths = plan.pathsToWrite.slice(offset, offset + batchSize);
  const batchWritten = await renderBatchToR2(
    mirror.bucket,
    env,
    data.origin,
    batchPaths,
    data.d1Bookmark,
    plan.r2Cache,
  );
  plan.writtenKeys.push(...batchWritten);

  await putR2WithRetry(mirror.bucket, planKey, JSON.stringify(plan), {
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
