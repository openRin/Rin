import type { RinEnv } from "@openrin/server";
import { resolveMirrorBucket, resolveTaskQueue } from "@openrin/server/bindings";
import { createBackgroundJob, scheduleDebouncedBackgroundJob } from "@openrin/server/task-manager";
import { finishMirrorTaskIfLive } from "../mirror/task-job-sync.ts";
import {
  MIRROR_DEBOUNCE_FULL_SECONDS,
  MIRROR_DEBOUNCE_PLUGIN_SECONDS,
  MIRROR_DEBOUNCE_TAIL_SECONDS,
} from "../mirror/types.ts";
import { isNoOpMirrorHint, markMirrorDirty, parseCacheScopeHeader } from "./mirror.ts";
import type { MirrorSyncTaskData } from "./mirror-queue.ts";

function mergeUniqueEntryIds(
  prev: Record<string, unknown>,
  next: Record<string, unknown>,
): Record<string, unknown> {
  const prevIds = Array.isArray(prev.entryIds) ? prev.entryIds : [];
  const nextIds = Array.isArray(next.entryIds) ? next.entryIds : [];
  const merged = [...new Set([...prevIds, ...nextIds])]
    .map((n) => Number(n))
    .filter((n) => Number.isSafeInteger(n) && n > 0)
    .slice(-100);
  return { ...prev, ...next, entryIds: merged };
}

export async function enqueueMirrorFullDebounced(
  env: RinEnv,
  origin: string,
  reason: string,
  options?: {
    immediate?: boolean;
    supersedeActive?: boolean;
    pathname?: string;
    method?: string;
    d1Bookmark?: string;
  },
): Promise<void> {
  const mirror = resolveMirrorBucket(env);
  const queue = resolveTaskQueue(env);
  if (!mirror || !queue) return;
  await markMirrorDirty(mirror.bucket, reason).catch((err) => {
    console.warn("[mirror] markMirrorDirty failed:", err);
  });
  const data: MirrorSyncTaskData = {
    origin,
    pathname: options?.pathname ?? "/api/v1/admin/settings",
    method: options?.method ?? "PATCH",
    cacheScopeHeader: "full",
    tier: "full",
    trackProgress: true,
    ...(options?.d1Bookmark ? { d1Bookmark: options.d1Bookmark } : {}),
  };
  if (options?.immediate) {
    const supersede = options.supersedeActive ?? true;
    const requestedId = crypto.randomUUID();
    const job = env.DB
      ? await createBackgroundJob(env.DB, {
          id: requestedId,
          type: "mirror:sync",
          pluginId: "r2-mirror",
          title: "adminSettings.mirrorTaskFull",
          permission: "site:manage",
          dedupeKey: "mirror:full",
          total: 1,
          status: "queued",
          retryable: true,
          retryPayload: data as Record<string, unknown>,
          meta: { scope: "full", reason },
          supersedeActive: supersede,
        })
      : null;
    if (!supersede && job && job.id !== requestedId) {
      return;
    }
    try {
      await queue.binding.send({
        type: "mirror:sync",
        data,
        ...(job ? { _job: { id: job.id, generation: job.generation, managed: true } } : {}),
      });
    } catch (err) {
      if (job && env.DB) {
        await finishMirrorTaskIfLive(env.DB, job.id, job.generation, "failed", {
          error: err instanceof Error ? err.message : String(err),
        });
      }
      throw err;
    }
    return;
  }
  if (env.DB) {
    await scheduleDebouncedBackgroundJob(env.DB, env, {
      type: "mirror:sync",
      data: data as Record<string, unknown>,
      dedupeKey: "mirror:full",
      delaySeconds: MIRROR_DEBOUNCE_FULL_SECONDS,
      pluginId: "r2-mirror",
      title: "adminSettings.mirrorTaskFull",
      permission: "site:manage",
      retryable: true,
      meta: { scope: "full", reason },
    });
    return;
  }
  await queue.binding.send({ type: "mirror:sync", data });
}

export async function dispatchTieredEntryMirrorSync(
  env: RinEnv,
  origin: string,
  entryIds: readonly number[],
  options?: { pathname?: string; method?: string; d1Bookmark?: string },
): Promise<void> {
  const queue = resolveTaskQueue(env);
  if (!queue || entryIds.length === 0) return;
  const ids = [...new Set(entryIds.filter((id) => Number.isSafeInteger(id) && id > 0))].sort(
    (a, b) => a - b,
  );
  if (ids.length === 0) return;
  const scopeHeader = `entry:${ids.join(",")}`;
  const hotData: MirrorSyncTaskData = {
    origin,
    pathname: options?.pathname ?? "/api/v1/admin/entries",
    method: options?.method ?? "PUT",
    cacheScopeHeader: scopeHeader,
    entryIds: ids,
    tier: "hot",
    ...(options?.d1Bookmark ? { d1Bookmark: options.d1Bookmark } : {}),
  };
  const hotJob = env.DB
    ? await createBackgroundJob(env.DB, {
        type: "mirror:sync",
        pluginId: "r2-mirror",
        title: "adminSettings.mirrorTaskEntryHot",
        permission: "site:manage",
        total: 1,
        status: "queued",
        retryable: true,
        retryPayload: hotData as Record<string, unknown>,
        meta: { scope: "entry", tier: "hot", entryIds: ids },
      })
    : null;
  try {
    await queue.binding.send({
      type: "mirror:sync",
      data: hotData,
      ...(hotJob ? { _job: { id: hotJob.id, generation: hotJob.generation, managed: true } } : {}),
    });
  } catch (err) {
    if (hotJob && env.DB) {
      await finishMirrorTaskIfLive(env.DB, hotJob.id, hotJob.generation, "failed", {
        error: err instanceof Error ? err.message : String(err),
      });
    }
    throw err;
  }

  const tailData: MirrorSyncTaskData = {
    ...hotData,
    tier: "tail",
  };
  if (env.DB) {
    await scheduleDebouncedBackgroundJob(env.DB, env, {
      type: "mirror:sync",
      data: tailData as Record<string, unknown>,
      dedupeKey: "mirror:tail",
      delaySeconds: MIRROR_DEBOUNCE_TAIL_SECONDS,
      pluginId: "r2-mirror",
      title: "adminSettings.mirrorTaskEntryTail",
      permission: "site:manage",
      retryable: true,
      meta: { scope: "entry", tier: "tail", entryIds: ids },
      mergeMeta: mergeUniqueEntryIds,
    });
  } else {
    await queue.binding.send({ type: "mirror:sync", data: tailData });
  }
}

export async function dispatchQueueCacheScopes(
  env: RinEnv,
  origin: string,
  cacheScopes: readonly string[],
): Promise<void> {
  const entryIds = new Set<number>();
  const pluginScopes = new Set<string>();
  const otherScopes = new Set<string>();
  let needsFull = false;

  for (const raw of cacheScopes) {
    const hint = parseCacheScopeHeader(raw);
    if (!hint || isNoOpMirrorHint(hint)) continue;
    if (hint.scope === "full") {
      needsFull = true;
    } else if (hint.scope === "entry") {
      if (hint.entryId) entryIds.add(hint.entryId);
      for (const id of hint.entryIds ?? []) entryIds.add(id);
    } else if (hint.scope === "plugin" && hint.pluginId) {
      pluginScopes.add(raw);
    } else {
      otherScopes.add(raw);
    }
  }

  if (needsFull) {
    await enqueueMirrorFullDebounced(env, origin, "queue:full").catch((err) =>
      console.warn("[mirror] queue full sync failed:", err),
    );
    return;
  }
  if (entryIds.size > 0) {
    await dispatchTieredEntryMirrorSync(env, origin, [...entryIds]).catch((err) =>
      console.warn("[mirror] queue tiered entry sync failed:", err),
    );
  }
  const queue = resolveTaskQueue(env);
  if (!queue) return;
  for (const scope of pluginScopes) {
    const pluginId = parseCacheScopeHeader(scope)?.pluginId ?? "plugin";
    if (env.DB) {
      await scheduleDebouncedBackgroundJob(env.DB, env, {
        type: "mirror:sync",
        data: {
          origin,
          pathname: "/api/v1/admin/plugins",
          method: "POST",
          cacheScopeHeader: scope,
        },
        dedupeKey: `mirror:plugin:${pluginId}`,
        delaySeconds: MIRROR_DEBOUNCE_PLUGIN_SECONDS,
        pluginId: "r2-mirror",
        title: "adminSettings.mirrorTaskPlugin",
        permission: "site:manage",
        retryable: true,
        meta: { scope: "plugin", pluginId },
      }).catch((err) => console.warn("[mirror] queue plugin sync failed:", err));
    } else {
      await queue.binding.send({
        type: "mirror:sync",
        data: {
          origin,
          pathname: "/api/v1/admin/plugins",
          method: "POST",
          cacheScopeHeader: scope,
        },
      });
    }
  }
  for (const scope of otherScopes) {
    await queue.binding
      .send({
        type: "mirror:sync",
        data: { origin, pathname: "/api/v1/admin/queue", method: "POST", cacheScopeHeader: scope },
      })
      .catch((err) => console.warn("[mirror] queue scope sync failed:", err));
  }
}
