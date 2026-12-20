import type { R2CacheConfig } from "@openrin/contracts";
import type { RinEnv } from "@openrin/server";
import {
  classifyMirrorMutation,
  dispatchMirrorSyncChunked,
  isNoOpMirrorHint,
  type MirrorMutationHint,
  parseCacheScopeHeader,
} from "./mirror.ts";

export interface MirrorSyncTaskData {
  origin?: string;
  pathname?: string;
  method?: string;
  cacheScopeHeader?: string | null;
  parsedBody?: Record<string, unknown> | null;
  entryIds?: number[];
  d1Bookmark?: string;
  trackProgress?: boolean;
  startedAt?: string;
  jobId?: string;
  offset?: number;
  chunkIndex?: number;
  totalChunks?: number;
  paths?: string[];
  prevHashes?: Record<string, string>;
  totalPaths?: number;
  initialOffset?: number;
  r2Cache?: R2CacheConfig;
}

export async function processMirrorSyncMessages(
  mirrorSyncMessages: Array<Message<unknown>>,
  env: RinEnv,
): Promise<void> {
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
    const parsedHeader = parseCacheScopeHeader(data.cacheScopeHeader ?? null);
    let hint =
      parsedHeader ??
      classifyMirrorMutation(
        data.pathname ?? "/api",
        data.method ?? "POST",
        data.parsedBody ?? null,
      );
    if (
      !parsedHeader &&
      Array.isArray(data.entryIds) &&
      data.entryIds.length > 0 &&
      (hint.scope === "entry" || hint.scope === "comment")
    ) {
      const validIds = data.entryIds.filter((id) => Number.isSafeInteger(id) && id > 0);
      if (validIds.length > 0) {
        hint = { ...hint, entryIds: [...new Set(validIds)] };
      }
    }
    if (isNoOpMirrorHint(hint)) {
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
    const normalizedIds = hint.entryIds?.length
      ? [...new Set(hint.entryIds)].sort((a, b) => a - b)
      : hint.entryId
        ? [hint.entryId]
        : [];
    const key = `${origin}|${hint.scope}|${hint.pluginId ?? ""}|${normalizedIds.join(",")}`;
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
