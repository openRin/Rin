import type { Kernel } from "@openrin/plugin-kernel";
import type { RinEnv } from "@openrin/server";
import { resolveMirrorBucket, resolveTaskQueue } from "@openrin/server/bindings";
import { isStaticSyncDeferred } from "@openrin/server/cache-scope";
import { createBackgroundJob, scheduleDebouncedBackgroundJob } from "@openrin/server/task-manager";
import type { WorkerAfterApiMutationContext } from "@openrin/web-host";
import { finishMirrorTaskIfLive } from "../mirror/task-job-sync.ts";
import { MIRROR_DEBOUNCE_PLUGIN_SECONDS } from "../mirror/types.ts";
import {
  classifyMirrorMutation,
  createInitialMirrorJob,
  dispatchMirrorSyncChunked,
  isNoOpMirrorHint,
  parseCacheScopeHeader,
  processMirrorFinalize,
  processMirrorRenderBatch,
} from "./mirror.ts";
import {
  dispatchQueueCacheScopes,
  dispatchTieredEntryMirrorSync,
  enqueueMirrorFullDebounced,
} from "./mirror-dispatch.ts";
import { type MirrorSyncTaskData, processMirrorSyncMessages } from "./mirror-queue.ts";
import type { MirrorSyncHandler } from "./types.ts";

export { dispatchTieredEntryMirrorSync, enqueueMirrorFullDebounced } from "./mirror-dispatch.ts";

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
          cacheScopeHeader: "full",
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
    job: {
      ...job,
      total: res.total ?? 0,
    },
  };
};

export function registerMirrorKernelService(kernel: Kernel): void {
  kernel.provide("mirrorSync" as never, runMirrorFullSync as never);
}

export async function handleMirrorAfterApiMutation(
  ctx: WorkerAfterApiMutationContext,
): Promise<Response> {
  const { env, pathname, method, origin, cacheScopeHeader, parsedBody } = ctx;
  const res = ctx.response;
  const mirror = resolveMirrorBucket(env);
  if (!mirror || isStaticSyncDeferred(res.headers)) {
    return res;
  }
  const d1Bookmark = res.headers.get("X-D1-Bookmark")?.trim() || undefined;
  if (pathname === "/api/v1/setup") {
    await enqueueMirrorFullDebounced(env, origin, "setup:initialized", {
      immediate: true,
      pathname,
      method,
      d1Bookmark,
    }).catch((err) => console.warn("[mirror] setup initial sync failed:", err));
    return res;
  }
  const hint =
    parseCacheScopeHeader(cacheScopeHeader) ?? classifyMirrorMutation(pathname, method, parsedBody);
  if (hint.scope === "full" && pathname !== "/api/v1/admin/mirror/sync") {
    await enqueueMirrorFullDebounced(env, origin, `${method} ${pathname}`, {
      pathname,
      method,
      d1Bookmark,
    }).catch((err) => console.warn("[mirror] debounced full sync failed:", err));
    return res;
  }
  if (isNoOpMirrorHint(hint)) {
    return res;
  }
  if (hint.scope === "entry") {
    const ids = hint.entryIds?.length ? hint.entryIds : hint.entryId ? [hint.entryId] : [];
    await dispatchTieredEntryMirrorSync(env, origin, ids, {
      pathname,
      method,
      d1Bookmark,
    }).catch((err) => console.warn("[mirror] tiered entry sync failed:", err));
    return res;
  }
  const queue = resolveTaskQueue(env);
  if (!queue) return res;
  if (hint.scope === "plugin" && hint.pluginId && env.DB) {
    await scheduleDebouncedBackgroundJob(env.DB, env, {
      type: "mirror:sync",
      data: {
        origin,
        pathname,
        method,
        cacheScopeHeader,
        d1Bookmark,
      },
      dedupeKey: `mirror:plugin:${hint.pluginId}`,
      delaySeconds: MIRROR_DEBOUNCE_PLUGIN_SECONDS,
      pluginId: "r2-mirror",
      title: "adminSettings.mirrorTaskPlugin",
      permission: "site:manage",
      retryable: true,
      meta: { scope: "plugin", pluginId: hint.pluginId },
    }).catch((err) => console.warn("[mirror] plugin debounced sync failed:", err));
    return res;
  }
  await queue.binding
    .send({
      type: "mirror:sync",
      data: {
        origin,
        pathname,
        method,
        cacheScopeHeader,
        parsedBody,
        ...(hint.entryIds?.length ? { entryIds: hint.entryIds } : {}),
        d1Bookmark,
      },
    })
    .catch((err) => console.warn("[mirror] incremental sync enqueue failed:", err));
  return res;
}

export async function handleMirrorQueueBatch(
  batch: MessageBatch<unknown>,
  env: RinEnv,
  runDefault: (
    messages: Message<unknown>[],
  ) => Promise<{ invalidated: boolean; cacheEpoch?: number; cacheScopes?: string[] }>,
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
      (result.invalidated || result.cacheScopes?.length) &&
      env.SITE_ORIGIN &&
      resolveMirrorBucket(env)
    ) {
      const scopes = new Set<string>(result.cacheScopes ?? []);
      if (scopes.size === 0) {
        for (const msg of otherMessages) {
          const body = msg.body as { type?: string; data?: { entryId?: unknown } } | null;
          if (body?.type === "entries:compile-translation") {
            const id = Number(body.data?.entryId);
            if (Number.isInteger(id) && id > 0) scopes.add(`entry:${id}`);
          }
        }
      }
      if (scopes.size > 0) {
        await dispatchQueueCacheScopes(env, env.SITE_ORIGIN, [...scopes]);
      }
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
          ...(Array.isArray(data.paths) && typeof data.chunkIndex === "number"
            ? {
                chunkIndex: data.chunkIndex,
                totalChunks: data.totalChunks,
                paths: data.paths,
                ...(data.prevHashes ? { prevHashes: data.prevHashes } : {}),
                totalPaths: data.totalPaths,
                initialOffset: data.initialOffset,
                startedAt: data.startedAt,
                r2Cache: data.r2Cache,
              }
            : { offset: Number(data.offset ?? 0) }),
          d1Bookmark: data.d1Bookmark,
          trackProgress: data.trackProgress,
          taskJobId: data.taskJobId,
          taskGeneration: data.taskGeneration,
        });
      } else if (body?.type === "mirror:finalize") {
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
      console.error(`[queue] ${body?.type} failed:`, err);
      msg.retry();
    }
  }

  if (mirrorSyncMessages.length > 0) {
    await processMirrorSyncMessages(mirrorSyncMessages, env);
  }
}
