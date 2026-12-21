import type { RinEnv } from "@openrin/server";
import { resolveMirrorBucket, resolveTaskQueue } from "@openrin/server/bindings";
import { lookupAffectedPages } from "@openrin/server/input-provenance";
import { createBackgroundJob, scheduleDebouncedBackgroundJob } from "@openrin/server/task-manager";
import { finishMirrorTaskIfLive } from "../mirror/task-job-sync.ts";
import { MIRROR_DEBOUNCE_FULL_SECONDS, MIRROR_DEBOUNCE_PLUGIN_SECONDS } from "../mirror/types.ts";
import { markMirrorDirty } from "./mirror.ts";
import type { MirrorSyncTaskData } from "./mirror-queue.ts";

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
): Promise<boolean> {
  const mirror = resolveMirrorBucket(env);
  const queue = resolveTaskQueue(env);
  if (!mirror || !queue) return false;
  await markMirrorDirty(mirror.bucket, reason).catch((err) => {
    console.warn("[mirror] markMirrorDirty failed:", err);
  });
  const data: MirrorSyncTaskData = {
    origin,
    pathname: options?.pathname ?? "/api/v1/admin/settings",
    method: options?.method ?? "PATCH",
    scope: "full",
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
    if (!supersede && job && job.id !== requestedId) return false;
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
    return true;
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
    return true;
  }
  await queue.binding.send({ type: "mirror:sync", data });
  return true;
}

export async function dispatchAffectedPathsSync(
  env: RinEnv,
  origin: string,
  paths: readonly string[],
  options?: { pathname?: string; method?: string; d1Bookmark?: string },
): Promise<boolean> {
  const queue = resolveTaskQueue(env);
  const uniquePaths = [...new Set(paths.filter(Boolean))];
  if (!queue || uniquePaths.length === 0) return false;
  const data: MirrorSyncTaskData = {
    origin,
    pathname: options?.pathname ?? "/api/v1/admin/entries",
    method: options?.method ?? "PUT",
    scope: "deps",
    paths: uniquePaths,
    tier: "hot",
    ...(options?.d1Bookmark ? { d1Bookmark: options.d1Bookmark } : {}),
  };
  const job = env.DB
    ? await createBackgroundJob(env.DB, {
        type: "mirror:sync",
        pluginId: "r2-mirror",
        title: "adminSettings.mirrorTaskEntryHot",
        permission: "site:manage",
        total: uniquePaths.length,
        status: "queued",
        retryable: true,
        retryPayload: data as Record<string, unknown>,
        meta: { scope: "deps", paths: uniquePaths },
      })
    : null;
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
  return true;
}

export async function dispatchQueueProvenance(
  env: RinEnv,
  origin: string,
  mutatedTags: readonly string[],
  structuralTables: readonly string[],
): Promise<void> {
  if (structuralTables.length > 0) {
    await enqueueMirrorFullDebounced(env, origin, `queue:${structuralTables.join(",")}`).catch(
      (err) => console.warn("[mirror] queue full sync failed:", err),
    );
    return;
  }
  if (!env.DB || mutatedTags.length === 0) return;
  const lookup = await lookupAffectedPages(env.DB, mutatedTags);
  if (lookup.overflow) {
    await enqueueMirrorFullDebounced(env, origin, "queue:overflow").catch((err) =>
      console.warn("[mirror] queue overflow sync failed:", err),
    );
    return;
  }
  if (lookup.paths.length > 0) {
    const queue = resolveTaskQueue(env);
    if (!queue) return;
    await scheduleDebouncedBackgroundJob(env.DB, env, {
      type: "mirror:sync",
      data: {
        origin,
        pathname: "/api/v1/admin/queue",
        method: "POST",
        scope: "deps",
        paths: lookup.paths,
      },
      dedupeKey: "mirror:queue:deps",
      delaySeconds: MIRROR_DEBOUNCE_PLUGIN_SECONDS,
      pluginId: "r2-mirror",
      title: "adminSettings.mirrorTaskPlugin",
      permission: "site:manage",
      retryable: true,
      meta: { scope: "deps", paths: lookup.paths },
    }).catch((err) => console.warn("[mirror] queue deps sync failed:", err));
  }
}
