import { type RinEnv, resolveMirrorBucket, resolveTaskQueue } from "@openrin/server";
import { AppError } from "@openrin/server/errors";
import { syncPageInputDepsInR2 } from "@openrin/server/input-provenance";
import { updateJobPhase } from "@openrin/server/task-manager";
import { publicPathToR2Key } from "./paths.ts";
import { type PreparedMirrorPlan, prepareMirrorPlan } from "./plan.ts";
import { chunkValues } from "./plan-queries.ts";
import { isR2RateLimitError, putR2WithRetry } from "./r2-retry.ts";
import { renderBatchToR2Detailed as render, runBounded } from "./render.ts";
import { listR2KeysByPrefix, readMirrorR2CacheConfig, resolveMirrorDb } from "./storage.ts";
import { finalizeSmallMirrorPlan, processMirrorFinalize } from "./sync-chunked-finalize.ts";
import {
  finishMirrorTaskIfLive,
  isMirrorTaskSuperseded,
  setMirrorChunkProgressIdempotent as setProgress,
} from "./task-job-sync.ts";
import * as jobs from "./types.ts";

export { processMirrorFinalize };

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

export async function claimFinalizeLock(
  bucket: R2Bucket,
  lockKey: string,
  options: FinalizeLockRetryOptions = {},
): Promise<boolean> {
  // Treat transient head() errors as unknown so conditional put() remains authoritative.
  const exists = () => bucket.head(lockKey).catch(() => null);
  if (await exists()) return false;
  for (let attempt = 0; ; attempt++) {
    try {
      const claimed = await bucket.put(lockKey, "1", {
        httpMetadata: { contentType: "text/plain", cacheControl: "no-store" },
        onlyIf: { etagDoesNotMatch: "*" },
      });
      return claimed !== null;
    } catch (err) {
      if (!isR2RateLimitError(err)) throw err;
      const { baseDelayMs = 200, maxDelayMs = 400 } = options;
      const jitter = Math.max(0, maxDelayMs - baseDelayMs) * (options.randomFn ?? Math.random)();
      await (options.sleepFn ?? sleep)(Math.round(baseDelayMs + jitter));
      if (await exists()) return false;
      if (attempt === 1) throw err;
    }
  }
}

type Batch = jobs.MirrorRenderBatchPayload;
type ParallelChunk = Batch & { paths: string[]; chunkIndex: number };
type JobRecord = jobs.MirrorJobPlan | jobs.MirrorChunkReceipt;

function putNoStoreJson(bucket: R2Bucket, key: string, value: JobRecord) {
  return putR2WithRetry(bucket, key, JSON.stringify(value), {
    httpMetadata: { contentType: "application/json", cacheControl: "no-store" },
  });
}

async function sendQueueMessages(queue: Queue, messages: MessageSendRequest[], delay = 250) {
  async function retryOnce(send: () => Promise<unknown>) {
    try {
      await send();
    } catch {
      await sleep(delay);
      await send();
    }
  }

  for (const batch of chunkValues(messages, 100)) {
    if (typeof queue.sendBatch === "function") {
      try {
        await retryOnce(() => queue.sendBatch(batch));
        continue;
      } catch {
        // Fall back to bounded individual sends after both batch attempts fail.
      }
    }
    await runBounded(batch, ({ body }) => retryOnce(() => queue.send(body)));
  }
}

function slicePrevHashes(paths: string[], hashes?: Record<string, string>) {
  if (!hashes) return;
  const prevHashes: Record<string, string> = {};
  for (const path of paths) {
    const key = publicPathToR2Key(path);
    if (hashes[key]) prevHashes[key] = hashes[key];
  }
  return Object.keys(prevHashes).length ? { prevHashes } : undefined;
}

function isMilestone(done: number, total: number) {
  return done === total - 1 || done % Math.max(1, Math.ceil(total / 4)) === 0;
}

type DispatchOptions = Pick<
  Batch,
  "trackProgress" | "startedAt" | "d1Bookmark" | "taskJobId" | "taskGeneration"
> & { retryDelayMs?: number };

type DispatchResult = { queued: boolean; written: number } & Partial<
  Record<"unchanged" | "failed" | "total" | "deleted" | "purged" | "durationMs", number>
>;

async function dispatchSmallPlan(
  bucket: R2Bucket,
  env: RinEnv,
  origin: string,
  plan: PreparedMirrorPlan,
  cache: PreparedMirrorPlan["r2Cache"],
  options: DispatchOptions & { startedAt: string; trackProgress: boolean },
) {
  const { pathsToWrite: paths, prevHashes } = plan;
  const { d1Bookmark: bookmark, ...task } = options;
  const progress = async (done: number, total: number) => {
    if (done < total && isMilestone(done, total)) {
      await setProgress(env.DB, task.taskJobId, task.taskGeneration, done, total);
    }
  };
  const rendered = await render(bucket, env, origin, paths, bookmark, cache, prevHashes, progress);
  const { writtenKeys, ...details } = rendered;
  const finalized = await finalizeSmallMirrorPlan(bucket, env, origin, plan, writtenKeys, {
    ...details,
    ...task,
  });
  return {
    queued: false,
    written: writtenKeys.length,
    unchanged: details.unchangedKeys.length,
    ...(details.failedKeys.length ? { failed: details.failedKeys.length } : {}),
    total: paths.length,
    ...finalized,
  };
}

export async function dispatchMirrorSyncChunked(
  env: RinEnv,
  origin: string,
  hint: jobs.MirrorMutationHint,
  options: DispatchOptions = {},
): Promise<DispatchResult> {
  const { taskJobId, taskGeneration, d1Bookmark } = options;
  const mirror = resolveMirrorBucket(env);
  const plan = await prepareMirrorPlan(env, hint, d1Bookmark);
  if (!mirror || !plan) {
    await finishMirrorTaskIfLive(env.DB, taskJobId, taskGeneration, "completed");
    return { queued: false, written: 0, total: 0, deleted: 0, purged: 0, durationMs: 0 };
  }

  const { bucket } = mirror;
  const { pathsToWrite, scope } = plan;
  const totalPaths = pathsToWrite.length;
  const phase = hint.tier ?? scope;
  const startedAt = options.startedAt ?? new Date().toISOString();
  const trackProgress = Boolean(options.trackProgress);
  const batchSize = jobs.resolveMirrorBatchSize(env);
  const r2Cache =
    plan.r2Cache ?? (await readMirrorR2CacheConfig(resolveMirrorDb(env.DB, d1Bookmark)));
  if (totalPaths <= batchSize) {
    if (taskJobId && env.DB) {
      await updateJobPhase(env.DB, taskJobId, phase, undefined, Math.max(1, totalPaths));
    }
    const inline = { taskJobId, taskGeneration, d1Bookmark, startedAt, trackProgress };
    return dispatchSmallPlan(bucket, env, origin, plan, r2Cache, inline);
  }

  const queue = resolveTaskQueue(env);
  if (!queue) throw new Error("TASK_QUEUE is required for chunked mirror sync");
  const chunks = chunkValues(pathsToWrite, batchSize);
  const jobId = crypto.randomUUID();
  const planKey = jobs.mirrorJobPlanKey(jobId);
  const counts = { totalPaths, totalChunks: chunks.length };
  const task = {
    ...(taskJobId ? { taskJobId } : {}),
    ...(taskGeneration !== undefined ? { taskGeneration } : {}),
  };
  const shared = { jobId, startedAt, r2Cache, ...counts, ...task };
  const { preloadedSite: _site, ...storedPlan } = plan;
  const job = { ...storedPlan, ...shared, writtenKeys: [], initialWrittenCount: 0 };
  await putNoStoreJson(bucket, planKey, job);
  if (taskJobId && env.DB) {
    await updateJobPhase(env.DB, taskJobId, phase, { ...counts, scope }, totalPaths);
  }

  const common = { ...shared, origin, d1Bookmark, trackProgress, initialOffset: 0 };
  const messages = chunks.map((paths, chunkIndex) => {
    const data = { ...common, chunkIndex, paths, ...slicePrevHashes(paths, plan.prevHashes) };
    return { body: { type: "mirror:render-batch", data } };
  });
  try {
    await sendQueueMessages(queue.binding, messages, options.retryDelayMs);
  } catch (err) {
    const message = err instanceof Error ? err.message || err.name : String(err);
    console.error("[mirror] Failed to enqueue mirror render batches:", message, err);
    // Best-effort plan cleanup so failed enqueue doesn't mask the 502 error.
    await bucket.delete(planKey).catch(() => undefined);
    const error = `Failed to enqueue background sync: ${message}`;
    await finishMirrorTaskIfLive(env.DB, taskJobId, taskGeneration, "failed", { error });
    throw AppError.raw("BAD_GATEWAY", 502, error);
  }
  return { queued: true, written: 0, total: totalPaths };
}

export async function processMirrorRenderBatch(env: RinEnv, data: Batch): Promise<void> {
  const mirror = resolveMirrorBucket(env);
  if (!mirror) return;
  const { paths, chunkIndex } = data;
  if (Array.isArray(paths) && typeof chunkIndex === "number") {
    return processParallelChunk(mirror.bucket, env, { ...data, paths, chunkIndex });
  }
  return processLegacyBatch(mirror.bucket, env, data);
}

async function processParallelChunk(bucket: R2Bucket, env: RinEnv, data: ParallelChunk) {
  const { jobId, origin, taskJobId, taskGeneration, trackProgress } = data;
  if (await isMirrorTaskSuperseded(env.DB, taskJobId, taskGeneration)) return;
  const { paths, chunkIndex, d1Bookmark, r2Cache, prevHashes } = data;
  const rendered = await render(bucket, env, origin, paths, d1Bookmark, r2Cache, prevHashes);
  const { writtenKeys, unchangedKeys, failedKeys, hashes, depEntries } = rendered;
  await putNoStoreJson(bucket, jobs.mirrorJobChunkKey(jobId, chunkIndex), {
    chunkIndex,
    writtenKeys,
    processed: paths.length,
    unchangedKeys: unchangedKeys.length ? unchangedKeys : undefined,
    failedKeys: failedKeys.length ? failedKeys : undefined,
    hashes: Object.keys(hashes).length ? hashes : undefined,
    depEntries: depEntries.length ? depEntries : undefined,
  });

  const done = (await listR2KeysByPrefix(bucket, jobs.mirrorJobChunkPrefix(jobId))).length;
  const total = Math.max(1, data.totalChunks ?? 1);
  if (done < total) {
    if (!taskJobId || !env.DB || !isMilestone(done, total)) return;
    const size = jobs.resolveMirrorBatchSize(env);
    const pages = Math.max(1, data.totalPaths ?? total * size);
    const completed = Math.min(pages - 1, (data.initialOffset ?? 0) + done * size);
    if (pages > 1) await setProgress(env.DB, taskJobId, taskGeneration, completed, pages);
    return;
  }

  const lockKey = jobs.mirrorJobFinalizeLockKey(jobId);
  if (!(await claimFinalizeLock(bucket, lockKey))) return;
  try {
    await processMirrorFinalize(env, { jobId, origin, trackProgress, taskJobId, taskGeneration });
  } catch (err) {
    // Best-effort lock release so a retry can re-attempt finalize without masking the original error.
    await bucket.delete(lockKey).catch(() => undefined);
    throw err;
  }
}

async function processLegacyBatch(bucket: R2Bucket, env: RinEnv, data: Batch) {
  const queue = resolveTaskQueue(env);
  if (!queue) return;
  const { jobId, origin, trackProgress, d1Bookmark } = data;
  const planKey = jobs.mirrorJobPlanKey(jobId);
  const obj = await bucket.get(planKey);
  if (!obj) return;
  const plan = JSON.parse(await obj.text()) as jobs.MirrorJobPlan;
  const { pathsToWrite, r2Cache, prevHashes } = plan;
  const offset = Math.max(0, data.offset ?? 0);
  const paths = pathsToWrite.slice(offset, offset + jobs.resolveMirrorBatchSize(env));
  const rendered = await render(bucket, env, origin, paths, d1Bookmark, r2Cache, prevHashes);
  plan.writtenKeys.push(...rendered.writtenKeys, ...rendered.unchangedKeys);
  await putNoStoreJson(bucket, planKey, plan);
  if (rendered.depEntries.length) await syncPageInputDepsInR2(bucket, rendered.depEntries);

  const next = offset + paths.length;
  const common = { jobId, origin, trackProgress };
  if (next < pathsToWrite.length) {
    const nextBatch = { ...common, offset: next, d1Bookmark };
    await queue.binding.send({ type: "mirror:render-batch", data: nextBatch });
  } else {
    await queue.binding.send({ type: "mirror:finalize", data: common });
  }
}
