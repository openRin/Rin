import type { Kernel } from "@openrin/plugin-kernel";
import type { RinEnv } from "@openrin/server";
import { resolveMirrorBucket, resolveTaskQueue } from "@openrin/server/bindings";
import { isStaticSyncDeferred } from "@openrin/server/cache-scope";
import type { WorkerAfterApiMutationContext } from "@openrin/web-host";
import {
  classifyMirrorMutation,
  createInitialMirrorJob,
  dispatchMirrorSyncChunked,
  isNoOpMirrorHint,
  markMirrorDirty,
  parseCacheScopeHeader,
  processMirrorFinalize,
  processMirrorRenderBatch,
} from "./mirror.ts";
import { type MirrorSyncTaskData, processMirrorSyncMessages } from "./mirror-queue.ts";
import type { MirrorSyncHandler } from "./types.ts";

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
  const res = await dispatchMirrorSyncChunked(
    env,
    origin,
    { scope: "full" },
    { trackProgress: Boolean(options?.background ?? true), startedAt: job.startedAt },
  );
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
  let res = ctx.response;
  const mirror = resolveMirrorBucket(env);
  if (!mirror || isStaticSyncDeferred(res.headers)) {
    return res;
  }
  const hint =
    parseCacheScopeHeader(cacheScopeHeader) ?? classifyMirrorMutation(pathname, method, parsedBody);
  if (
    hint.scope === "full" &&
    pathname !== "/api/v1/admin/mirror/sync" &&
    pathname !== "/api/v1/plugins/demo-mode/seed"
  ) {
    await markMirrorDirty(mirror.bucket, `${method} ${pathname}`).catch(() => {});
    const headers = new Headers(res.headers);
    headers.set("X-Rin-Mirror-Rebuild-Required", "1");
    res = new Response(res.body, {
      status: res.status,
      statusText: res.statusText,
      headers,
    });
  } else if (!isNoOpMirrorHint(hint)) {
    const d1Bookmark = res.headers.get("X-D1-Bookmark")?.trim() || undefined;
    const queue = resolveTaskQueue(env);
    if (queue) {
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
        .catch(() => {});
    }
  }
  return res;
}

export async function handleMirrorQueueBatch(
  batch: MessageBatch<unknown>,
  env: RinEnv,
  runDefault: (
    messages: Message<unknown>[],
  ) => Promise<{ invalidated: boolean; cacheEpoch?: number }>,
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
    if (result.invalidated && env.SITE_ORIGIN && resolveMirrorBucket(env)) {
      const compiledEntryIds = new Set<number>();
      let hasMediaUrlRewrite = false;
      for (const msg of otherMessages) {
        const body = msg.body as { type?: string; data?: { entryId?: unknown } } | null;
        if (body?.type === "entries:compile-translation") {
          const id = Number(body.data?.entryId);
          if (Number.isInteger(id) && id > 0) compiledEntryIds.add(id);
        } else if (body?.type === "media:rewrite-urls") {
          hasMediaUrlRewrite = true;
        }
      }
      const mirror = resolveMirrorBucket(env);
      const queue = resolveTaskQueue(env);
      if (hasMediaUrlRewrite && mirror) {
        await markMirrorDirty(mirror.bucket, "media:rewrite-urls").catch(() => {});
      }
      if (queue && compiledEntryIds.size > 0) {
        const ids = [...compiledEntryIds].sort((a, b) => a - b);
        await queue.binding
          .send({
            type: "mirror:sync",
            data: {
              origin: env.SITE_ORIGIN,
              pathname: "/api/v1/admin/entries",
              method: "PUT",
              cacheScopeHeader: `entry:${ids.join(",")}`,
              entryIds: ids,
            },
          })
          .catch(() => {});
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
        });
      } else if (body?.type === "mirror:finalize") {
        await processMirrorFinalize(env, {
          jobId: data.jobId,
          origin,
          trackProgress: data.trackProgress,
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
