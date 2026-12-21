import type { Kernel } from "@openrin/plugin-kernel";
import type { RinEnv } from "@openrin/server";
import { resolveMirrorBucket } from "@openrin/server/bindings";
import { isD1QuotaError } from "@openrin/server/errors";
import { createBackgroundJob } from "@openrin/server/task-manager";
import type { WorkerAfterApiMutationContext } from "@openrin/web-host";
import { finishMirrorTaskIfLive } from "../mirror/task-job-sync.ts";
import {
  createInitialMirrorJob,
  dispatchMirrorSyncChunked,
  processMirrorFinalize,
  processMirrorRenderBatch,
} from "./mirror.ts";
import {
  dispatchAffectedPathsSync,
  dispatchQueueProvenance,
  enqueueMirrorFullDebounced,
} from "./mirror-dispatch.ts";
import { type MirrorSyncTaskData, processMirrorSyncMessages } from "./mirror-queue.ts";
import type { MirrorSyncHandler } from "./types.ts";

export { dispatchAffectedPathsSync, enqueueMirrorFullDebounced } from "./mirror-dispatch.ts";

function withTaskQueuedHeader(res: Response): Response {
  try {
    res.headers.set("X-Rin-Task-Queued", "1");
    return res;
  } catch {
    const headers = new Headers(res.headers);
    headers.set("X-Rin-Task-Queued", "1");
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
  }
}

export const runMirrorFullSync: MirrorSyncHandler = async (origin, env, options) => {
  const mirror = resolveMirrorBucket(env);
  if (!mirror) {
    return {
      ok: true,
      scope: "full",
      written: 0,
      deleted: 0,
      purged: 0,
      durationMs: 0,
      skipped: true,
    };
  }
  const t0 = Date.now();
  const job = createInitialMirrorJob();
  const bgJob = env.DB
    ? await createBackgroundJob(env.DB, {
        type: "mirror:sync",
        pluginId: "r2-mirror",
        title: "adminSettings.mirrorTaskFull",
        permission: "site:manage",
        dedupeKey: "mirror:full",
        total: 1,
        status: "running",
        retryable: true,
        retryPayload: {
          origin,
          pathname: "/api/v1/admin/mirror/sync",
          method: "POST",
          scope: "full",
          tier: "full",
          trackProgress: true,
        },
        meta: { scope: "full" },
        supersedeActive: true,
      })
    : null;
  let res: Awaited<ReturnType<typeof dispatchMirrorSyncChunked>>;
  try {
    res = await dispatchMirrorSyncChunked(
      env,
      origin,
      { scope: "full", tier: "full" },
      {
        trackProgress: Boolean(options?.background ?? true),
        startedAt: job.startedAt,
        taskJobId: bgJob?.id,
        taskGeneration: bgJob?.generation,
      },
    );
  } catch (err) {
    if (bgJob && env.DB) {
      await finishMirrorTaskIfLive(env.DB, bgJob.id, bgJob.generation, "failed", {
        error: err instanceof Error ? err.message : String(err),
      });
    }
    throw err;
  }
  if (!res.queued) {
    return {
      ok: true,
      scope: "full",
      written: res.written,
      deleted: res.deleted ?? 0,
      purged: res.purged ?? 0,
      durationMs: res.durationMs ?? Math.max(0, Date.now() - t0),
      background: false,
    };
  }
  return {
    ok: true,
    scope: "full",
    written: res.written,
    deleted: 0,
    purged: 0,
    durationMs: 0,
    accepted: true,
    background: true,
    job: { ...job, total: res.total ?? 0 },
  };
};

export function registerMirrorKernelService(kernel: Kernel): void {
  kernel.provide("mirrorSync" as never, runMirrorFullSync as never);
}

export async function handleMirrorAfterApiMutation(
  ctx: WorkerAfterApiMutationContext,
): Promise<Response> {
  const { env, pathname, method, origin, affectedPaths, overflow, structuralTables } = ctx;
  const res = ctx.response;
  const mirror = resolveMirrorBucket(env);
  if (!mirror || pathname === "/api/v1/admin/mirror/sync") return res;

  const d1Bookmark = res.headers.get("X-D1-Bookmark")?.trim() || undefined;
  if (
    res.headers.get("X-Rin-Task-Defer-Mirror") === "1" &&
    !overflow &&
    structuralTables.length === 0
  ) {
    return res;
  }
  let queued = false;

  if (pathname === "/api/v1/setup") {
    queued = await enqueueMirrorFullDebounced(env, origin, "setup:initialized", {
      immediate: true,
      pathname,
      method,
      d1Bookmark,
    }).catch((err) => {
      console.warn("[mirror] setup initial sync failed:", err);
      return false;
    });
  } else if (overflow || structuralTables.length > 0) {
    const reason = overflow ? `${method} ${pathname} (overflow)` : structuralTables.join(",");
    queued = await enqueueMirrorFullDebounced(env, origin, reason, {
      pathname,
      method,
      d1Bookmark,
    }).catch((err) => {
      console.warn("[mirror] debounced full sync failed:", err);
      return false;
    });
  } else if (affectedPaths.length > 0) {
    queued = await dispatchAffectedPathsSync(env, origin, affectedPaths, {
      pathname,
      method,
      d1Bookmark,
    }).catch((err) => {
      console.warn("[mirror] affected paths sync failed:", err);
      return false;
    });
  }

  return queued ? withTaskQueuedHeader(res) : res;
}

export async function handleMirrorQueueBatch(
  batch: MessageBatch<unknown>,
  env: RinEnv,
  runDefault: (messages: Message<unknown>[]) => Promise<{
    invalidated: boolean;
    cacheEpoch?: number;
    mutatedTags?: string[];
    structuralTables?: string[];
  }>,
): Promise<void> {
  const mirrorSyncMessages: Array<Message<unknown>> = [];
  const mirrorBatchMessages: Array<Message<unknown>> = [];
  const otherMessages: Array<Message<unknown>> = [];

  for (const msg of batch.messages) {
    const body = msg.body as { type?: string } | null;
    if (body?.type === "mirror:sync") mirrorSyncMessages.push(msg);
    else if (body?.type === "mirror:render-batch" || body?.type === "mirror:finalize") {
      mirrorBatchMessages.push(msg);
    } else otherMessages.push(msg);
  }

  if (otherMessages.length > 0) {
    const result = await runDefault(otherMessages);
    if (
      (result.invalidated || result.mutatedTags?.length || result.structuralTables?.length) &&
      env.SITE_ORIGIN &&
      resolveMirrorBucket(env)
    ) {
      await dispatchQueueProvenance(
        env,
        env.SITE_ORIGIN,
        result.mutatedTags ?? [],
        result.structuralTables ?? [],
      ).catch((err) => {
        if (isD1QuotaError(err)) {
          console.error("[queue] Skipping mirror provenance dispatch due to D1 quota limit:", err);
          return;
        }
        throw err;
      });
    }
  }

  for (const msg of mirrorBatchMessages) {
    const body = msg.body as { type?: string; data?: MirrorSyncTaskData } | null;
    const data = body?.data ?? {};
    const origin = data.origin?.trim() || env.SITE_ORIGIN?.trim() || "";
    if (!origin || !data.jobId) {
      msg.ack();
      continue;
    }
    try {
      if (body?.type === "mirror:render-batch") {
        await processMirrorRenderBatch(env, {
          jobId: data.jobId,
          origin,
          offset: data.offset,
          chunkIndex: data.chunkIndex,
          totalChunks: data.totalChunks,
          paths: data.paths,
          prevHashes: data.prevHashes,
          totalPaths: data.totalPaths,
          initialOffset: data.initialOffset,
          startedAt: data.startedAt,
          d1Bookmark: data.d1Bookmark,
          r2Cache: data.r2Cache,
          trackProgress: data.trackProgress,
          taskJobId: data.taskJobId,
          taskGeneration: data.taskGeneration,
        });
      } else {
        await processMirrorFinalize(env, {
          jobId: data.jobId,
          origin,
          trackProgress: data.trackProgress,
          taskJobId: data.taskJobId,
          taskGeneration: data.taskGeneration,
        });
      }
      msg.ack();
    } catch (err) {
      if (isD1QuotaError(err)) {
        console.error(`[queue] Dropping ${body?.type ?? "mirror"} due to D1 quota limit:`, err);
        msg.ack();
        continue;
      }
      console.error(`[queue] ${body?.type ?? "mirror"} failed:`, err);
      msg.retry();
    }
  }

  if (mirrorSyncMessages.length > 0) {
    await processMirrorSyncMessages(mirrorSyncMessages, env);
  }
}
