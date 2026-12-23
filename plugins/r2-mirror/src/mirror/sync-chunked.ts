import type { RinEnv } from "@openrin/server";
import { resolveMirrorBucket, resolveTaskQueue } from "@openrin/server/bindings";
import { AppError } from "@openrin/server/errors";
import { assertWorkerAssetsFresh, getWorkerAssetManifestHash } from "./asset-fingerprint.ts";
import { canRenderInline, enqueueChunks, processLegacyBatch } from "./chunk-queue.ts";
import { publicPathToR2Key } from "./paths.ts";
import { chunkValues, type PreparedMirrorPlan, prepareMirrorPlan } from "./plan.ts";
import { renderBatchToR2Detailed } from "./render.ts";
import {
  listR2KeysByPrefix,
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
  claimMirrorPublisher,
  finishMirrorTaskIfLive,
  isMirrorTaskSuperseded,
  recoverMirrorPublisher,
  releaseMirrorPublisher,
  setMirrorChunkProgressIdempotent,
} from "./task-job-sync.ts";
import {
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
  | "taskJobId"
  | "taskGeneration"
  | "startedAt"
  | "trackProgress"
  | "d1Bookmark"
  | "expectedAssetsHash"
  | "deployAssetsFingerprint"
> &
  Pick<MirrorJobPlan, "absorbedJobs"> & { retryDelayMs?: number };

interface DispatchResult extends Partial<MirrorSyncResult> {
  queued: boolean;
  busy?: boolean;
  total: number;
  written: number;
}

const empty = { written: 0, deleted: 0, purged: 0, durationMs: 0 };
const TEXT_ENCODER = new TextEncoder();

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
    options,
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

export async function dispatchMirrorSyncChunked(
  env: RinEnv,
  origin: string,
  hint: MirrorMutationHint,
  options: SyncOptions = {},
): Promise<DispatchResult> {
  const { taskJobId, taskGeneration } = options;
  if (!env.DB || !taskJobId || taskGeneration === undefined)
    return dispatchPlan(env, origin, hint, options);
  const claimed = await claimMirrorPublisher(env.DB, taskJobId, taskGeneration);
  if (!claimed && !(await recoverMirrorPublisher(env.DB, taskJobId, taskGeneration)))
    return { queued: true, busy: true, total: 0, written: 0 };
  try {
    // An abandoned plan may have published only some objects and dependencies.
    const effective = claimed ? hint : { scope: "full" as const };
    return await dispatchPlan(env, origin, effective, {
      ...options,
      d1Bookmark:
        effective.scope === "full" ? "first-primary" : (options.d1Bookmark ?? "first-primary"),
    });
  } catch (err) {
    await releaseMirrorPublisher(env.DB, taskJobId, taskGeneration);
    throw err;
  }
}

async function dispatchPlan(
  env: RinEnv,
  origin: string,
  hint: MirrorMutationHint,
  options: SyncOptions,
): Promise<DispatchResult> {
  const {
    startedAt = new Date().toISOString(),
    d1Bookmark,
    taskJobId,
    taskGeneration,
    trackProgress,
  } = options;
  const mirror = resolveMirrorBucket(env);
  const emptyDeps =
    hint.scope === "deps" &&
    !hint.structuralTables?.length &&
    !hint.paths?.length &&
    !hint.targets?.length;
  const plan = mirror && !emptyDeps && (await prepareMirrorPlan(env, hint, d1Bookmark));
  if (!mirror || !plan) {
    await finishMirrorTaskIfLive(env.DB, taskJobId, taskGeneration, "completed");
    return { queued: false, total: 0, ...empty };
  }
  const { bucket } = mirror;
  const total = plan.pathsToWrite.length;
  const batchSize = resolveMirrorBatchSize(env);
  if (canRenderInline(env, plan, batchSize)) {
    return {
      queued: false,
      total,
      ...(await renderInline(bucket, env, origin, plan, { ...options, startedAt })),
    };
  }
  const queue = resolveTaskQueue(env);
  if (!queue) throw new Error("TASK_QUEUE is required for chunked mirror sync");
  const chunks = chunkValues(plan.pathsToWrite, batchSize);
  const { preloadedSite: site, depsByPath: _depsByPath, ...storedPlan } = plan;
  const preloadedSite =
    site && TEXT_ENCODER.encode(JSON.stringify(site)).byteLength <= 32_768 ? site : undefined;
  const r2Cache = plan.r2Cache ?? (await readMirrorR2CacheConfig(resolveMirrorDb(env, d1Bookmark)));
  const jobId = crypto.randomUUID();
  const expectedAssetsHash =
    options.expectedAssetsHash ?? (await getWorkerAssetManifestHash()) ?? undefined;
  const info = {
    jobId,
    startedAt,
    taskJobId,
    taskGeneration,
    r2Cache,
    expectedAssetsHash,
    totalChunks: chunks.length,
    totalPaths: total,
  };
  const job: MirrorJobPlan = {
    absorbedJobs: options.absorbedJobs,
    ...storedPlan,
    ...info,
    deployAssetsFingerprint: options.deployAssetsFingerprint,
    writtenKeys: [],
    initialWrittenCount: 0,
  };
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
    if (
      preloadedSite &&
      TEXT_ENCODER.encode(
        JSON.stringify({ type: "mirror:render-batch", data: { ...data, preloadedSite } }),
      ).length < 120_000
    ) {
      data.preloadedSite = preloadedSite;
    }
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

export async function processMirrorRenderBatch(
  env: RinEnv,
  data: MirrorRenderBatchPayload,
): Promise<void> {
  const mirror = resolveMirrorBucket(env);
  if (!mirror) return;
  const { bucket } = mirror;
  const { jobId, origin, chunkIndex, totalChunks, paths } = data;
  const { taskJobId, taskGeneration, trackProgress } = data;
  await assertWorkerAssetsFresh(data.expectedAssetsHash);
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
      data.preloadedSite,
      data.prevHashes,
      data,
    );
  if (await isMirrorTaskSuperseded(env.DB, taskJobId, taskGeneration)) return;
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
