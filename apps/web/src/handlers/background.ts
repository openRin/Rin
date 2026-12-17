import type { RinEnv } from "@openrin/server";
import { resolveMirrorBucket, resolveTaskQueue } from "@openrin/server/bindings";
import {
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
}

export async function handleQueue(
  batch: MessageBatch<unknown>,
  env: RinEnv,
  ctx: ExecutionContext,
): Promise<void> {
  const mirrorMessages: Array<Message<unknown>> = [];
  const otherMessages: Array<Message<unknown>> = [];

  for (const msg of batch.messages) {
    const body = msg.body as { type?: string } | null;
    if (body?.type === "mirror:sync") {
      mirrorMessages.push(msg);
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
          for (const msg of otherMessages) {
            const body = msg.body as { type?: string; data?: { entryId?: unknown } } | null;
            if (body?.type === "entries:compile-translation") {
              const id = Number(body.data?.entryId);
              if (Number.isInteger(id) && id > 0) compiledEntryIds.add(id);
            }
          }
          if (compiledEntryIds.size > 0) {
            const queue = resolveTaskQueue(env);
            if (queue) {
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
            } else {
              const { syncMirrorMutation } = await import("../lib/r2-mirror.ts");
              for (const entryId of compiledEntryIds) {
                await syncMirrorMutation(env, env.SITE_ORIGIN, { scope: "entry", entryId }).catch(
                  () => {},
                );
              }
            }
          }
        }
      }
    }
  }

  if (mirrorMessages.length > 0) {
    const { classifyMirrorMutation, parseCacheScopeHeader, syncMirrorFull, syncMirrorMutation } =
      await import("../lib/r2-mirror.ts");
    const deduped = new Map<
      string,
      {
        origin: string;
        hint: MirrorMutationHint;
        d1Bookmark?: string;
        msgs: Array<Message<unknown>>;
      }
    >();

    let hasFull = false;
    let fullOrigin = env.SITE_ORIGIN?.trim() || "";
    let fullBookmark: string | undefined;

    for (const msg of mirrorMessages) {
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
      }
      const key = `${origin}|${hint.scope}|${hint.entryId ?? ""}`;
      const existing = deduped.get(key);
      if (existing) {
        if (data.d1Bookmark) existing.d1Bookmark = data.d1Bookmark;
        existing.msgs.push(msg);
      } else {
        deduped.set(key, { origin, hint, d1Bookmark: data.d1Bookmark, msgs: [msg] });
      }
    }

    if (hasFull && fullOrigin) {
      try {
        await syncMirrorFull(env, fullOrigin, { d1Bookmark: fullBookmark });
        for (const msg of mirrorMessages) msg.ack();
      } catch (err) {
        console.error("[queue] mirror:sync full failed:", err);
        for (const msg of mirrorMessages) msg.retry();
      }
      return;
    }

    for (const group of deduped.values()) {
      try {
        await syncMirrorMutation(env, group.origin, group.hint, { d1Bookmark: group.d1Bookmark });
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
        const { syncMirrorFull } = await import("../lib/r2-mirror.ts");
        await syncMirrorFull(env, env.SITE_ORIGIN).catch(() => {});
      }
    }
  }
}
