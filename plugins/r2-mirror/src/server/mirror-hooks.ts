import type { Kernel } from "@openrin/plugin-kernel";
import type { RinEnv } from "@openrin/server";
import { resolveMirrorBucket, resolveTaskQueue } from "@openrin/server/bindings";
import { isD1ReadOnlyOrQuotaError } from "@openrin/server/errors";
import { isPublicFallbackTag } from "@openrin/server/input-provenance";
import type { WorkerAfterApiMutationContext, WorkerLifecycleHooks } from "@openrin/web-host";
import { retryMessageWithDelay, StaleWorkerAssetsError } from "../mirror/asset-fingerprint.ts";
import { markMirrorDirty, readDepsState } from "../mirror/storage.ts";
import { finishMirrorTaskIfLive } from "../mirror/task-job-sync.ts";
import {
  createInitialMirrorJob,
  dispatchMirrorSyncChunked,
  processMirrorFinalize,
  processMirrorRenderBatch,
} from "./mirror.ts";
import {
  adminSync,
  canReconcile,
  dispatchAffectedPathsSync,
  dispatchQueueProvenance,
  enqueueMirrorFullDebounced,
  fullSync,
  hasMirrorPublisher,
  mutationTargets,
  withFullMirrorJob,
} from "./mirror-dispatch.ts";
import { type MirrorSyncTaskData, processMirrorSyncMessages } from "./mirror-queue.ts";
import type { MirrorSyncHandler } from "./types.ts";

export { dispatchAffectedPathsSync, enqueueMirrorFullDebounced };

export const runMirrorFullSync: MirrorSyncHandler = async (origin, env, options) => {
  const empty = { ok: true, scope: "full", written: 0, deleted: 0, purged: 0, durationMs: 0 };
  if (!resolveMirrorBucket(env)) return { ...empty, skipped: true };

  const start = Date.now();
  const job = createInitialMirrorJob();
  const spec = {
    status: "running",
    retryPayload: { origin, ...adminSync, ...fullSync },
    meta: { scope: "full" },
    supersedeActive: true,
  } as const;
  return withFullMirrorJob(env.DB, spec, async (task) => {
    const hint = { scope: "full", tier: "full" } as const;
    const result = await dispatchMirrorSyncChunked(env, origin, hint, {
      trackProgress: options?.background ?? true,
      startedAt: job.startedAt,
      taskJobId: task?.id,
      taskGeneration: task?.generation,
    });
    const { written, queued, total, deleted = 0, purged = 0, durationMs } = result;
    if (result.busy && task) {
      const queue = resolveTaskQueue(env);
      if (!queue) throw new Error("TASK_QUEUE required to defer mirror publication");
      await queue.binding.send(
        {
          type: "mirror:sync",
          data: { origin, ...adminSync, ...fullSync },
          _job: { id: task.id, generation: task.generation, managed: true },
        },
        { delaySeconds: 5 },
      );
    }
    if (queued) {
      return { ...empty, written, accepted: true, background: true, job: { ...job, total } };
    }
    return {
      ...empty,
      written,
      deleted,
      purged,
      durationMs: durationMs ?? Math.max(0, Date.now() - start),
      background: false,
    };
  });
};

export function registerMirrorKernelService(kernel: Kernel): void {
  kernel.provide("mirrorSync", runMirrorFullSync);
}

export async function preservePublishingMutation(env: RinEnv, request: Request, tags: string[]) {
  const bucket = resolveMirrorBucket(env)?.bucket;
  if (!env.DB || !bucket) return;
  const [publishing, index] = await Promise.all([
    hasMirrorPublisher(env.DB),
    readDepsState(bucket),
  ]);
  const url = new URL(request.url);
  const origin = env.SITE_ORIGIN?.trim() || url.origin;
  if (index === "malformed") {
    await enqueueMirrorFullDebounced(env, origin, "malformed dependency index", {
      d1Bookmark: "first-primary",
    });
    return;
  }
  if (!publishing) return;
  await dispatchAffectedPathsSync(env, origin, [], {
    method: request.method,
    pathname: url.pathname,
    d1Bookmark: "first-primary",
    targets: tags.filter(isPublicFallbackTag),
  });
}

async function dispatchMutation(ctx: WorkerAfterApiMutationContext, bucket: R2Bucket) {
  const { env, pathname, method, origin, affectedPaths, overflow, structuralTables } = ctx;
  const { headers } = ctx.response;
  const d1Bookmark = headers.get("X-D1-Bookmark")?.trim();
  const options = { pathname, method, d1Bookmark };
  const global = overflow || ctx.mutatedTags.includes("site:pageSize");
  const full = global || structuralTables.length > 0;
  if (!full && headers.get("X-Rin-Task-Defer-Mirror") === "1") return false;
  if (pathname === "/api/v1/setup") {
    return enqueueMirrorFullDebounced(env, origin, "setup:initialized", {
      ...options,
      immediate: true,
    });
  }
  if (!global && structuralTables.length && (await canReconcile(env, structuralTables))) {
    return dispatchAffectedPathsSync(env, origin, affectedPaths, {
      ...options,
      structuralTables: [...structuralTables],
      targets: mutationTargets(ctx.mutatedTags),
    });
  }
  if (full) {
    const reason = overflow
      ? `${method} ${pathname} (overflow)`
      : structuralTables.join(",") || "site:pageSize";
    return enqueueMirrorFullDebounced(env, origin, reason, options);
  }
  if (affectedPaths.length)
    return dispatchAffectedPathsSync(env, origin, affectedPaths, {
      ...options,
      targets: mutationTargets(ctx.mutatedTags),
    });
  if (!ctx.mutatedTags.some(isPublicFallbackTag)) return false;
  if ((await readDepsState(bucket)) === "valid") return false;
  return enqueueMirrorFullDebounced(env, origin, `${method} ${pathname} (unindexed)`, options);
}

export async function handleMirrorAfterApiMutation(
  ctx: WorkerAfterApiMutationContext,
): Promise<Response> {
  const { response, pathname } = ctx;
  const mirror = resolveMirrorBucket(ctx.env);
  if (!mirror || pathname === adminSync.pathname) return response;
  const queued = await dispatchMutation(ctx, mirror.bucket).catch((err) => {
    console.warn("[mirror] mutation sync failed:", err);
    return false;
  });
  if (!queued) return response;
  try {
    response.headers.set("X-Rin-Task-Queued", "1");
    return response;
  } catch {
    const { body, status, statusText } = response;
    const headers = new Headers(response.headers);
    headers.set("X-Rin-Task-Queued", "1");
    return new Response(body, { status, statusText, headers });
  }
}

type RunDefault = Parameters<NonNullable<WorkerLifecycleHooks["onQueueBatch"]>>[3];
type MirrorMessage = { type: string; data?: MirrorSyncTaskData };

export async function handleMirrorQueueBatch(
  batch: MessageBatch<unknown>,
  env: RinEnv,
  runDefault: RunDefault,
): Promise<void> {
  const groups = Object.groupBy(batch.messages, ({ body }) => {
    const type = (body as MirrorMessage | null)?.type;
    if (type === "mirror:sync") return "sync";
    if (type === "mirror:render-batch" || type === "mirror:finalize") return "chunks";
    return "other";
  });

  if (groups.other) {
    const { mutatedTags = [], structuralTables = [] } = await runDefault(groups.other);
    if (env.SITE_ORIGIN && resolveMirrorBucket(env)) {
      await dispatchQueueProvenance(env, env.SITE_ORIGIN, mutatedTags, structuralTables).catch(
        (err) => {
          if (!isD1ReadOnlyOrQuotaError(err)) throw err;
          console.error("[queue] Skipping mirror provenance dispatch due to D1 quota limit:", err);
        },
      );
    }
  }
  for (const msg of groups.chunks ?? []) {
    const { type, data } = msg.body as MirrorMessage;
    const origin = data?.origin?.trim() || env.SITE_ORIGIN?.trim();
    try {
      if (origin && data?.jobId) {
        const handleChunk =
          type === "mirror:render-batch" ? processMirrorRenderBatch : processMirrorFinalize;
        await handleChunk(env, { ...data, jobId: data.jobId, origin });
      }
      msg.ack();
    } catch (err) {
      if (err instanceof StaleWorkerAssetsError) {
        console.warn(
          `[queue] Deferring ${type} on stale Worker isolate (have=${err.actualHash.slice(0, 12)}, want=${err.expectedHash.slice(0, 12)})`,
        );
        if (msg.attempts >= 6) {
          const bucket = resolveMirrorBucket(env)?.bucket;
          if (bucket) await markMirrorDirty(bucket, "deploy:stale-worker-isolate").catch(() => {});
          if (data?.taskJobId) {
            await finishMirrorTaskIfLive(env.DB, data.taskJobId, data.taskGeneration, "failed", {
              error: err.message,
            }).catch(() => {});
          }
          msg.ack();
        } else {
          retryMessageWithDelay(msg, 10);
        }
        continue;
      }
      console.error(`[queue] ${type} failed:`, err);
      const quota = isD1ReadOnlyOrQuotaError(err);
      if (data?.taskJobId && (quota || msg.attempts >= 3)) {
        await finishMirrorTaskIfLive(env.DB, data.taskJobId, data.taskGeneration, "failed", {
          error: String(err),
        }).catch((failure) => console.error("[queue] Failed to close mirror publisher:", failure));
      }
      if (quota) msg.ack();
      else msg.retry();
    }
  }
  if (groups.sync) await processMirrorSyncMessages(groups.sync, env);
}
