import type { InboundEmailMessage } from "@openrin/plugin-kernel/server";
import type { RinEnv } from "@openrin/server";
import { resolveMirrorBucket, resolveTaskQueue } from "@openrin/server/bindings";
import {
  handleEmail as serverHandleEmail,
  handleQueue as serverHandleQueue,
  handleScheduled as serverHandleScheduled,
} from "@openrin/server/runtime";
import { API_AOT_DISPATCH } from "../generated/api-dispatch.ts";
import { BUNDLED_SERVER_PLUGINS, FORCED_MODULE_IDS } from "../generated/server-plugins.ts";
import { invalidateEdgeEpoch } from "../lib/edge-cache.ts";
import { invalidateIsolateCaches } from "../lib/isolate-cache.ts";
import type { MirrorMutationHint } from "../lib/r2-mirror.ts";

interface MirrorSyncTaskData {
  origin?: string;
  pathname?: string;
  method?: string;
  cacheScopeHeader?: string | null;
  parsedBody?: Record<string, unknown> | null;
  d1Bookmark?: string;
  trackProgress?: boolean;
  startedAt?: string;
  jobId?: string;
  offset?: number;
}

export async function handleQueue(
  batch: MessageBatch<unknown>,
  env: RinEnv,
  ctx: ExecutionContext,
): Promise<void> {
  const mirrorSyncMessages: Array<Message<unknown>> = [];
  const mirrorBatchMessages: Array<Message<unknown>> = [];
  const otherMessages: Array<Message<unknown>> = [];

  for (const msg of batch.messages) {
    const body = msg.body as { type?: string } | null;
    if (body?.type === "mirror:sync") {
      mirrorSyncMessages.push(msg);
    } else if (body?.type === "mirror:render-batch" || body?.type === "mirror:finalize") {
      mirrorBatchMessages.push(msg);
    } else {
      otherMessages.push(msg);
    }
  }

  if (otherMessages.length > 0) {
    const result = await serverHandleQueue(
      { ...batch, messages: otherMessages } as MessageBatch<unknown>,
      env,
      ctx,
      BUNDLED_SERVER_PLUGINS,
      FORCED_MODULE_IDS,
      undefined,
      API_AOT_DISPATCH,
    );
    if (result.invalidated) {
      invalidateIsolateCaches();
      if (env.SITE_ORIGIN) {
        await invalidateEdgeEpoch(env.SITE_ORIGIN, result.cacheEpoch);
        if (resolveMirrorBucket(env)) {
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
            const { markMirrorDirty } = await import("../lib/r2-mirror.ts");
            await markMirrorDirty(mirror.bucket, "media:rewrite-urls").catch(() => {});
          }
          if (queue && compiledEntryIds.size > 0) {
            for (const entryId of compiledEntryIds) {
              await queue.binding
                .send({
                  type: "mirror:sync",
                  data: {
                    origin: env.SITE_ORIGIN,
                    pathname: "/api/v1/admin/entries",
                    method: "PUT",
                    cacheScopeHeader: `entry:${entryId}`,
                  },
                })
                .catch(() => {});
            }
          }
        }
      }
    }
  }

  if (mirrorBatchMessages.length > 0) {
    const { processMirrorFinalize, processMirrorRenderBatch } = await import("../lib/r2-mirror.ts");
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
            offset: Number(data.offset ?? 0),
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
  }

  if (mirrorSyncMessages.length > 0) {
    const { classifyMirrorMutation, dispatchMirrorSyncChunked, parseCacheScopeHeader } =
      await import("../lib/r2-mirror.ts");
    const deduped = new Map<
      string,
      {
        origin: string;
        hint: MirrorMutationHint;
        d1Bookmark?: string;
        trackProgress?: boolean;
        startedAt?: string;
        msgs: Array<Message<unknown>>;
      }
    >();

    let hasFull = false;
    let fullOrigin = env.SITE_ORIGIN?.trim() || "";
    let fullBookmark: string | undefined;
    let fullTrackProgress = false;
    let fullStartedAt: string | undefined;

    for (const msg of mirrorSyncMessages) {
      const body = msg.body as { data?: MirrorSyncTaskData } | null;
      const data = body?.data ?? {};
      const origin = data.origin?.trim() || env.SITE_ORIGIN?.trim() || "";
      if (!origin) {
        msg.ack();
        continue;
      }
      const hint =
        parseCacheScopeHeader(data.cacheScopeHeader ?? null) ??
        classifyMirrorMutation(
          data.pathname ?? "/api",
          data.method ?? "POST",
          data.parsedBody ?? null,
        );
      if (hint.scope === "none") {
        msg.ack();
        continue;
      }
      if (hint.scope === "full") {
        hasFull = true;
        fullOrigin = origin;
        if (data.d1Bookmark) fullBookmark = data.d1Bookmark;
        if (data.trackProgress) fullTrackProgress = true;
        if (data.startedAt) fullStartedAt = data.startedAt;
      }
      const key = `${origin}|${hint.scope}|${hint.entryId ?? ""}`;
      const existing = deduped.get(key);
      if (existing) {
        if (data.d1Bookmark) existing.d1Bookmark = data.d1Bookmark;
        if (data.trackProgress) existing.trackProgress = true;
        if (data.startedAt) existing.startedAt = data.startedAt;
        existing.msgs.push(msg);
      } else {
        deduped.set(key, {
          origin,
          hint,
          d1Bookmark: data.d1Bookmark,
          trackProgress: data.trackProgress,
          startedAt: data.startedAt,
          msgs: [msg],
        });
      }
    }

    if (hasFull && fullOrigin) {
      try {
        await dispatchMirrorSyncChunked(
          env,
          fullOrigin,
          { scope: "full" },
          {
            d1Bookmark: fullBookmark,
            trackProgress: fullTrackProgress,
            startedAt: fullStartedAt,
          },
        );
        for (const msg of mirrorSyncMessages) msg.ack();
      } catch (err) {
        console.error("[queue] mirror:sync full failed:", err);
        for (const msg of mirrorSyncMessages) msg.retry();
      }
      return;
    }

    for (const group of deduped.values()) {
      try {
        await dispatchMirrorSyncChunked(env, group.origin, group.hint, {
          d1Bookmark: group.d1Bookmark,
          trackProgress: group.trackProgress,
          startedAt: group.startedAt,
        });
        for (const msg of group.msgs) msg.ack();
      } catch (err) {
        console.error("[queue] mirror:sync failed:", err);
        for (const msg of group.msgs) msg.retry();
      }
    }
  }
}

export async function handleScheduled(
  controller: ScheduledController,
  env: RinEnv,
  ctx: ExecutionContext,
): Promise<void> {
  const result = await serverHandleScheduled(
    controller,
    env,
    ctx,
    BUNDLED_SERVER_PLUGINS,
    FORCED_MODULE_IDS,
    undefined,
    API_AOT_DISPATCH,
  );
  if (result.invalidated) {
    invalidateIsolateCaches();
    if (env.SITE_ORIGIN) {
      await invalidateEdgeEpoch(env.SITE_ORIGIN, result.cacheEpoch);
      if (resolveMirrorBucket(env)) {
        const queue = resolveTaskQueue(env);
        if (queue) {
          await queue.binding
            .send({
              type: "mirror:sync",
              data: {
                origin: env.SITE_ORIGIN,
                pathname: "/__cron",
                method: "POST",
                cacheScopeHeader: "full",
              },
            })
            .catch(() => {});
        }
      }
    }
  }
}

export async function handleEmail(
  message: InboundEmailMessage,
  env: RinEnv,
  ctx: ExecutionContext,
): Promise<void> {
  await serverHandleEmail(
    message,
    env,
    ctx,
    BUNDLED_SERVER_PLUGINS,
    FORCED_MODULE_IDS,
    undefined,
    API_AOT_DISPATCH,
  );
}
