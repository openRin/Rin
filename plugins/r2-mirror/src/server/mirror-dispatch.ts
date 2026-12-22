import type { RinEnv } from "@openrin/server";
import { resolveMirrorBucket, resolveTaskQueue } from "@openrin/server/bindings";
import { lookupAffectedPages } from "@openrin/server/input-provenance";
import {
  createBackgroundJob,
  findActiveJobByDedupeKey,
  scheduleDebouncedBackgroundJob,
} from "@openrin/server/task-manager";
import { finishMirrorTaskIfLive } from "../mirror/task-job-sync.ts";
import {
  MIRROR_DEBOUNCE_DEPS_SECONDS,
  MIRROR_DEBOUNCE_FULL_SECONDS,
  MIRROR_DEBOUNCE_PLUGIN_SECONDS,
} from "../mirror/types.ts";
import { markMirrorDirty } from "./mirror.ts";
import type { MirrorSyncTaskData } from "./mirror-queue.ts";

/** Preserves i18n lookup for historical background_jobs rows in D1. */
export const LEGACY_MIRROR_TASK_TITLE_KEYS = [
  "adminSettings.mirrorTaskEntryTail",
  "adminSettings.mirrorTaskPlugin",
] as const;

async function cancelPendingDepsMirrors(db: D1Database): Promise<void> {
  const nowIso = new Date().toISOString();
  await db
    .prepare(
      "UPDATE background_jobs SET status = 'cancelled', retryable = 0, last_error = 'adminTasks.errSuperseded', finished_at = ?, updated_at = ? WHERE dedupe_key IN ('mirror:queue:deps', 'mirror:deps') AND status = 'scheduled'",
    )
    .bind(nowIso, nowIso)
    .run();
}

function mergeStringPaths(existing: unknown, incoming: readonly string[]): string[] {
  const out = new Set<string>();
  if (Array.isArray(existing)) {
    for (const p of existing) {
      if (typeof p === "string" && p.trim()) out.add(p.trim());
    }
  }
  for (const p of incoming) {
    if (p.trim()) out.add(p.trim());
  }
  return [...out];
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
    if (env.DB) await cancelPendingDepsMirrors(env.DB);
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
    await cancelPendingDepsMirrors(env.DB);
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
  if (env.DB) {
    const activeFull = await findActiveJobByDedupeKey(env.DB, "mirror:full");
    if (activeFull && (activeFull.status === "scheduled" || activeFull.status === "queued")) {
      return true;
    }
    const existingDeps = await findActiveJobByDedupeKey(env.DB, "mirror:deps");
    const mergedPaths =
      existingDeps?.status === "scheduled"
        ? mergeStringPaths(existingDeps.meta?.paths, uniquePaths)
        : uniquePaths;
    await scheduleDebouncedBackgroundJob(env.DB, env, {
      type: "mirror:sync",
      data: { ...data, paths: mergedPaths } as Record<string, unknown>,
      dedupeKey: "mirror:deps",
      delaySeconds: MIRROR_DEBOUNCE_DEPS_SECONDS,
      pluginId: "r2-mirror",
      title: "adminSettings.mirrorTaskEntryHot",
      permission: "site:manage",
      retryable: true,
      meta: { scope: "deps", paths: mergedPaths },
      mergeMeta: (prev, next) => ({
        ...prev,
        ...next,
        paths: mergeStringPaths(
          prev.paths,
          Array.isArray(next.paths) ? (next.paths as string[]) : [],
        ),
      }),
    });
    return true;
  }
  await queue.binding.send({ type: "mirror:sync", data });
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
  const lookup = await lookupAffectedPages(
    env.DB,
    mutatedTags,
    200,
    resolveMirrorBucket(env)?.bucket,
  );
  if (lookup.overflow) {
    await enqueueMirrorFullDebounced(env, origin, "queue:overflow").catch((err) =>
      console.warn("[mirror] queue overflow sync failed:", err),
    );
    return;
  }
  if (lookup.paths.length > 0) {
    const queue = resolveTaskQueue(env);
    if (!queue) return;
    const activeFull = await findActiveJobByDedupeKey(env.DB, "mirror:full");
    if (activeFull && (activeFull.status === "scheduled" || activeFull.status === "queued")) {
      return;
    }
    const existingDeps = await findActiveJobByDedupeKey(env.DB, "mirror:queue:deps");
    const mergedPaths =
      existingDeps?.status === "scheduled"
        ? mergeStringPaths(existingDeps.meta?.paths, lookup.paths)
        : [...new Set(lookup.paths.filter(Boolean))];
    await scheduleDebouncedBackgroundJob(env.DB, env, {
      type: "mirror:sync",
      data: {
        origin,
        pathname: "/api/v1/admin/queue",
        method: "POST",
        scope: "deps",
        paths: mergedPaths,
      },
      dedupeKey: "mirror:queue:deps",
      delaySeconds: MIRROR_DEBOUNCE_PLUGIN_SECONDS,
      pluginId: "r2-mirror",
      title: "adminSettings.mirrorTaskDeps",
      permission: "site:manage",
      retryable: true,
      meta: { scope: "deps", paths: mergedPaths },
      mergeMeta: (prev, next) => ({
        ...prev,
        ...next,
        paths: mergeStringPaths(
          prev.paths,
          Array.isArray(next.paths) ? (next.paths as string[]) : [],
        ),
      }),
    }).catch((err) => console.warn("[mirror] queue deps sync failed:", err));
  }
}
