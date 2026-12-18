import { type RinEnv, resolveMirrorBucket, resolveTaskQueue } from "@openrin/server";
import { collectPurgeUrls } from "./paths.ts";
import { prepareMirrorPlan } from "./plan.ts";
import { renderBatchToR2 } from "./render.ts";
import {
  clearMirrorDirty,
  purgeCloudflareZoneUrls,
  writeMirrorManifest,
  writeMirrorSyncProgress,
} from "./storage.ts";
import {
  JOB_PLAN_PREFIX,
  MIRROR_BATCH_SIZE,
  type MirrorJobPlan,
  type MirrorMutationHint,
} from "./types.ts";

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

  if (plan.pathsToWrite.length <= MIRROR_BATCH_SIZE) {
    const writtenKeys = await renderBatchToR2(
      mirror.bucket,
      env,
      origin,
      plan.pathsToWrite,
      options?.d1Bookmark,
    );
    for (let i = 0; i < plan.keysToDelete.length; i += 20) {
      await Promise.all(
        plan.keysToDelete.slice(i, i + 20).map((k) => mirror.bucket.delete(k).catch(() => {})),
      );
    }
    const finalKeys = [...new Set([...plan.baseKeys, ...writtenKeys])];
    await writeMirrorManifest(mirror.bucket, {
      epoch: plan.epoch,
      keys: finalKeys,
      entryKeys: plan.entryKeys,
    });
    if (plan.scope === "full") {
      await clearMirrorDirty(mirror.bucket, startedAt);
    }
    const purgeUrls = collectPurgeUrls(origin, [...writtenKeys, ...plan.keysToDelete]);
    const purged = await purgeCloudflareZoneUrls(env, purgeUrls);
    if (trackProgress) {
      const now = new Date().toISOString();
      await writeMirrorSyncProgress(mirror.bucket, {
        status: "completed",
        total: plan.pathsToWrite.length,
        completed: plan.pathsToWrite.length,
        written: writtenKeys.length,
        deleted: plan.keysToDelete.length,
        purged,
        startedAt,
        updatedAt: now,
        finishedAt: now,
        durationMs: Math.max(0, Date.now() - Date.parse(startedAt)),
      }).catch(() => {});
    }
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
      )
    : [];
  if (initialWritten.length > 0) {
    await purgeCloudflareZoneUrls(env, collectPurgeUrls(origin, initialWritten)).catch(() => 0);
  }
  const initialOffset = shouldRenderFirstBatchNow ? MIRROR_BATCH_SIZE : 0;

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
  };
  await mirror.bucket.put(`${JOB_PLAN_PREFIX}${jobId}.json`, JSON.stringify(jobPlan), {
    httpMetadata: { contentType: "application/json", cacheControl: "no-store" },
  });
  if (trackProgress) {
    await writeMirrorSyncProgress(mirror.bucket, {
      status: "running",
      total: plan.pathsToWrite.length,
      completed: 0,
      written: 0,
      deleted: 0,
      purged: 0,
      startedAt,
      updatedAt: new Date().toISOString(),
      finishedAt: null,
      durationMs: null,
    }).catch(() => {});
  }
  await queue.binding.send({
    type: "mirror:render-batch",
    data: {
      jobId,
      origin,
      offset: initialOffset,
      d1Bookmark: options?.d1Bookmark,
      trackProgress,
    },
  });
  return { queued: true, written: initialWritten.length };
}

export async function processMirrorRenderBatch(
  env: RinEnv,
  data: {
    jobId: string;
    origin: string;
    offset: number;
    d1Bookmark?: string;
    trackProgress?: boolean;
  },
): Promise<void> {
  const mirror = resolveMirrorBucket(env);
  const queue = resolveTaskQueue(env);
  if (!mirror || !queue) return;

  const planKey = `${JOB_PLAN_PREFIX}${data.jobId}.json`;
  const obj = await mirror.bucket.get(planKey);
  if (!obj) return;
  const plan = JSON.parse(await obj.text()) as MirrorJobPlan;

  const offset = Math.max(0, data.offset);
  const batchPaths = plan.pathsToWrite.slice(offset, offset + MIRROR_BATCH_SIZE);
  const batchWritten = await renderBatchToR2(
    mirror.bucket,
    env,
    data.origin,
    batchPaths,
    data.d1Bookmark,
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

export async function processMirrorFinalize(
  env: RinEnv,
  data: { jobId: string; origin: string; trackProgress?: boolean },
): Promise<void> {
  const mirror = resolveMirrorBucket(env);
  if (!mirror) return;

  const planKey = `${JOB_PLAN_PREFIX}${data.jobId}.json`;
  const obj = await mirror.bucket.get(planKey);
  if (!obj) return;
  const plan = JSON.parse(await obj.text()) as MirrorJobPlan;

  for (let i = 0; i < plan.keysToDelete.length; i += 20) {
    await Promise.all(
      plan.keysToDelete.slice(i, i + 20).map((k) => mirror.bucket.delete(k).catch(() => {})),
    );
  }

  const finalKeys = [...new Set([...plan.baseKeys, ...plan.writtenKeys])];
  await writeMirrorManifest(mirror.bucket, {
    epoch: plan.epoch,
    keys: finalKeys,
    entryKeys: plan.entryKeys,
  });
  if (plan.scope === "full") {
    await clearMirrorDirty(mirror.bucket, plan.startedAt);
  }

  const purgeUrls = collectPurgeUrls(data.origin, [...plan.writtenKeys, ...plan.keysToDelete]);
  const purged = await purgeCloudflareZoneUrls(env, purgeUrls);
  await mirror.bucket.delete(planKey).catch(() => {});

  if (data.trackProgress) {
    const now = new Date().toISOString();
    await writeMirrorSyncProgress(mirror.bucket, {
      status: "completed",
      total: plan.pathsToWrite.length,
      completed: plan.pathsToWrite.length,
      written: plan.writtenKeys.length,
      deleted: plan.keysToDelete.length,
      purged,
      startedAt: plan.startedAt,
      updatedAt: now,
      finishedAt: now,
      durationMs: Math.max(0, Date.now() - Date.parse(plan.startedAt)),
    }).catch(() => {});
  }
}
