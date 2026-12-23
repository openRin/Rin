import type { RinEnv } from "@openrin/server";
import { resolveMirrorBucket, resolveTaskQueue } from "@openrin/server/bindings";
import { AppError } from "@openrin/server/errors";
import { syncPageInputDepsInR2 } from "@openrin/server/input-provenance";
import { publicPathToR2Key } from "./paths.ts";
import { chunkValues, type PreparedMirrorPlan, prepareMirrorPlan } from "./plan.ts";
import { renderBatchToR2Detailed, runBounded } from "./render.ts";
import {
  listR2KeysByPrefix,
  readMirrorJson,
  readMirrorR2CacheConfig,
  resolveMirrorDb,
  writeMirrorJson,
} from "./storage.ts";
import {
  claimFinalizeLock,
  finalizeSmallMirrorPlan,
  processMirrorFinalize,
} from "./sync-chunked-finalize.ts";
import {
  finishMirrorTaskIfLive,
  isMirrorTaskSuperseded,
  setMirrorChunkProgressIdempotent,
} from "./task-job-sync.ts";
import {
  CONCURRENCY,
  type MirrorChunkReceipt,
  type MirrorJobPlan,
  type MirrorMutationHint,
  type MirrorRenderBatchPayload,
  type MirrorSyncResult,
  mirrorJobChunkKey,
  mirrorJobChunkPrefix,
  mirrorJobFinalizeLockKey,
  mirrorJobPlanKey,
  resolveMirrorBatchSize,
} from "./types.ts";

export { claimFinalizeLock, processMirrorFinalize };

type SyncOptions = Pick<
  MirrorRenderBatchPayload,
  "taskJobId" | "taskGeneration" | "startedAt" | "trackProgress" | "d1Bookmark"
> & { retryDelayMs?: number };

interface DispatchResult extends Partial<MirrorSyncResult> {
  queued: boolean;
  total: number;
  written: number;
}

const empty = { written: 0, deleted: 0, purged: 0, durationMs: 0 };
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function renderInline(
  bucket: R2Bucket,
  env: RinEnv,
  origin: string,
  plan: PreparedMirrorPlan,
  options: SyncOptions & { startedAt: string },
) {
  const { writtenKeys, ...outcome } = await renderBatchToR2Detailed(
    bucket,
    env,
    origin,
    plan.pathsToWrite,
    options.d1Bookmark,
    plan.r2Cache,
    plan.preloadedSite,
    plan.prevHashes,
  );
  const stats = await finalizeSmallMirrorPlan(bucket, env, origin, plan, writtenKeys, {
    ...options,
    trackProgress: options.trackProgress ?? false,
    ...outcome,
  });
  return {
    ...stats,
    written: writtenKeys.length,
    unchanged: outcome.unchangedKeys.length,
    ...(outcome.failedKeys.length ? { failed: outcome.failedKeys.length } : {}),
  };
}

export async function syncMirrorMutation(
  env: RinEnv,
  origin: string,
  hint: MirrorMutationHint,
  options: SyncOptions = {},
): Promise<MirrorSyncResult> {
  const startedAt = options.startedAt ?? new Date().toISOString();
  const mirror = resolveMirrorBucket(env);
  const plan = mirror && (await prepareMirrorPlan(env, hint, options.d1Bookmark));
  if (!mirror || !plan) return { ok: true, scope: hint.scope, skipped: true, ...empty };
  const stats = await renderInline(mirror.bucket, env, origin, plan, { ...options, startedAt });
  return { ok: true, scope: plan.scope, ...stats };
}

export function syncMirrorFull(env: RinEnv, origin: string, options?: SyncOptions) {
  return syncMirrorMutation(env, origin, { scope: "full" }, options);
}

async function enqueueChunks(queue: Queue<unknown>, messages: { body: unknown }[], delay: number) {
  async function retry(send: () => Promise<unknown>) {
    try {
      await send();
    } catch {
      if (delay) await sleep(delay);
      await send();
    }
  }
  for (const batch of chunkValues(messages, 100)) {
    if (queue.sendBatch) {
      try {
        await retry(() => queue.sendBatch(batch));
        continue;
      } catch (err) {
        console.warn("[mirror] Falling back to individual queue sends", err);
      }
    }
    await runBounded(batch, CONCURRENCY, ({ body }) => retry(() => queue.send(body)));
  }
}

export async function dispatchMirrorSyncChunked(
  env: RinEnv,
  origin: string,
  hint: MirrorMutationHint,
  options: SyncOptions = {},
): Promise<DispatchResult> {
  const {
    startedAt = new Date().toISOString(),
    d1Bookmark,
    taskJobId,
    taskGeneration,
    trackProgress,
  } = options;
  const mirror = resolveMirrorBucket(env);
  const emptyDeps = hint.scope === "deps" && !hint.structuralTables?.length && !hint.paths?.length;
  const plan = mirror && !emptyDeps && (await prepareMirrorPlan(env, hint, d1Bookmark));
  if (!mirror || !plan) {
    await finishMirrorTaskIfLive(env.DB, taskJobId, taskGeneration, "completed");
    return { queued: false, total: 0, ...empty };
  }
  const { bucket } = mirror;
  const total = plan.pathsToWrite.length;
  const batchSize = resolveMirrorBatchSize(env);
  if (total <= batchSize) {
    return {
      queued: false,
      total,
      ...(await renderInline(bucket, env, origin, plan, { ...options, startedAt })),
    };
  }
  const queue = resolveTaskQueue(env);
  if (!queue) throw new Error("TASK_QUEUE is required for chunked mirror sync");
  const chunks = chunkValues(plan.pathsToWrite, batchSize);
  const { preloadedSite: _site, ...storedPlan } = plan;
  const r2Cache = plan.r2Cache ?? (await readMirrorR2CacheConfig(resolveMirrorDb(env, d1Bookmark)));
  const jobId = crypto.randomUUID();
  const info = {
    jobId,
    startedAt,
    taskJobId,
    taskGeneration,
    r2Cache,
    totalChunks: chunks.length,
    totalPaths: total,
  };
  const job: MirrorJobPlan = { ...storedPlan, ...info, writtenKeys: [], initialWrittenCount: 0 };
  const messages = chunks.map((paths, chunkIndex) => {
    const prevHashes: Record<string, string> = {};
    for (const path of paths) {
      const key = publicPathToR2Key(path);
      const hash = plan.prevHashes?.[key];
      if (hash) prevHashes[key] = hash;
    }
    const data: MirrorRenderBatchPayload = {
      ...info,
      origin,
      d1Bookmark,
      trackProgress,
      chunkIndex,
      paths,
      prevHashes,
      initialOffset: 0,
    };
    return { body: { type: "mirror:render-batch", data } };
  });
  if (taskJobId) {
    await env.DB.prepare(
      "UPDATE background_jobs SET total = ?, completed = 0 WHERE id = ? AND (? IS NULL OR generation = ?) AND status IN ('queued','running')",
    )
      .bind(total, taskJobId, taskGeneration ?? null, taskGeneration ?? null)
      .run();
  }
  const planKey = mirrorJobPlanKey(jobId);
  await writeMirrorJson(bucket, planKey, job);
  try {
    await enqueueChunks(queue.binding, messages, options.retryDelayMs ?? 150);
  } catch (err) {
    await bucket.delete(planKey);
    const error = `Failed to enqueue background sync: ${err instanceof Error ? err.message : String(err)}`;
    await finishMirrorTaskIfLive(env.DB, taskJobId, taskGeneration, "failed", { error });
    throw AppError.raw("BAD_GATEWAY", 502, error);
  }
  return { queued: true, total, written: 0 };
}

async function processLegacyBatch(bucket: R2Bucket, env: RinEnv, data: MirrorRenderBatchPayload) {
  const queue = resolveTaskQueue(env);
  if (!queue) return;
  const key = mirrorJobPlanKey(data.jobId);
  const plan = await readMirrorJson<MirrorJobPlan>(bucket, key);
  if (!plan) return;
  const offset = data.offset ?? 0;
  const paths = plan.pathsToWrite.slice(offset, offset + resolveMirrorBatchSize(env));
  const result = await renderBatchToR2Detailed(
    bucket,
    env,
    data.origin,
    paths,
    data.d1Bookmark,
    plan.r2Cache,
    undefined,
    plan.prevHashes,
  );
  if (result.depEntries.length) await syncPageInputDepsInR2(bucket, result.depEntries);
  plan.writtenKeys.push(...result.writtenKeys, ...result.unchangedKeys);
  plan.keysToDelete.push(...(result.goneKeys ?? []));
  plan.failedKeys ??= [];
  plan.failedKeys.push(...result.failedKeys);
  plan.prevHashes = { ...plan.prevHashes, ...result.hashes };
  await writeMirrorJson(bucket, key, plan);
  const next = offset + paths.length;
  await queue.binding.send(
    next < plan.pathsToWrite.length
      ? { type: "mirror:render-batch", data: { ...data, offset: next } }
      : { type: "mirror:finalize", data },
  );
}

export async function processMirrorRenderBatch(
  env: RinEnv,
  data: MirrorRenderBatchPayload,
): Promise<void> {
  const mirror = resolveMirrorBucket(env);
  if (!mirror) return;
  const { bucket } = mirror;
  const { jobId, origin, chunkIndex, totalChunks, paths } = data;
  const { taskJobId, taskGeneration, trackProgress } = data;
  if (await isMirrorTaskSuperseded(env.DB, taskJobId, taskGeneration)) return;
  if (chunkIndex === undefined || !totalChunks || !paths) {
    return processLegacyBatch(bucket, env, data);
  }
  const { writtenKeys, unchangedKeys, failedKeys, goneKeys, hashes, depEntries } =
    await renderBatchToR2Detailed(
      bucket,
      env,
      origin,
      paths,
      data.d1Bookmark,
      data.r2Cache,
      undefined,
      data.prevHashes,
    );
  const receipt: MirrorChunkReceipt = {
    chunkIndex,
    processed: paths.length,
    writtenKeys,
    unchangedKeys: unchangedKeys.length ? unchangedKeys : undefined,
    failedKeys: failedKeys.length ? failedKeys : undefined,
    goneKeys: goneKeys?.length ? goneKeys : undefined,
    hashes: Object.keys(hashes).length ? hashes : undefined,
    depEntries: depEntries.length ? depEntries : undefined,
  };
  await writeMirrorJson(bucket, mirrorJobChunkKey(jobId, chunkIndex), receipt);
  const done = (await listR2KeysByPrefix(bucket, mirrorJobChunkPrefix(jobId))).length;
  if (done < totalChunks) {
    const step = Math.ceil(totalChunks / 4);
    if (taskJobId && (done % step === 0 || done === totalChunks - 1)) {
      const size = resolveMirrorBatchSize(env);
      const total = data.totalPaths ?? totalChunks * size;
      const completed = Math.min(total - 1, (data.initialOffset ?? 0) + done * size);
      await setMirrorChunkProgressIdempotent(env.DB, taskJobId, taskGeneration, completed, total);
    }
    return;
  }
  const lock = mirrorJobFinalizeLockKey(jobId);
  if (!(await claimFinalizeLock(bucket, lock))) return;
  try {
    await processMirrorFinalize(env, { jobId, origin, trackProgress, taskJobId, taskGeneration });
  } catch (err) {
    await bucket.delete(lock);
    throw err;
  }
}
