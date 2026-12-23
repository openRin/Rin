import type { Kernel } from "@openrin/plugin-kernel";
import type { RinEnv } from "@openrin/server";
import { resolveMirrorBucket } from "@openrin/server/bindings";
import { isD1QuotaError } from "@openrin/server/errors";
import { isPublicFallbackTag, PAGE_INPUT_DEPS_R2_KEY } from "@openrin/server/input-provenance";
import type { WorkerAfterApiMutationContext, WorkerLifecycleHooks } from "@openrin/web-host";
import {
  createInitialMirrorJob,
  dispatchMirrorSyncChunked,
  processMirrorFinalize,
  processMirrorRenderBatch,
} from "./mirror.ts";
import {
  adminSync,
  dispatchAffectedPathsSync,
  dispatchQueueProvenance,
  enqueueMirrorFullDebounced,
  fullSync,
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

async function dispatchMutation(ctx: WorkerAfterApiMutationContext, bucket: R2Bucket) {
  const { env, pathname, method, origin, affectedPaths, overflow, structuralTables } = ctx;
  const { headers } = ctx.response;
  const d1Bookmark = headers.get("X-D1-Bookmark")?.trim();
  const options = { pathname, method, d1Bookmark };
  const full = overflow || structuralTables.length > 0;
  if (!full && headers.get("X-Rin-Task-Defer-Mirror") === "1") return false;
  if (pathname === "/api/v1/setup") {
    return enqueueMirrorFullDebounced(env, origin, "setup:initialized", {
      ...options,
      immediate: true,
    });
  }
  if (full) {
    const reason = overflow ? `${method} ${pathname} (overflow)` : structuralTables.join(",");
    return enqueueMirrorFullDebounced(env, origin, reason, options);
  }
  if (affectedPaths.length) return dispatchAffectedPathsSync(env, origin, affectedPaths, options);
  if (!ctx.mutatedTags.some(isPublicFallbackTag)) return false;
  if ((await bucket.head(PAGE_INPUT_DEPS_R2_KEY)) !== null) return false;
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
          if (!isD1QuotaError(err)) throw err;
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
      console.error(`[queue] ${type} failed:`, err);
      if (isD1QuotaError(err)) msg.ack();
      else msg.retry();
    }
  }
  if (groups.sync) await processMirrorSyncMessages(groups.sync, env);
}
