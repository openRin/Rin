import type { BackgroundJobDTO } from "@openrin/contracts";
import type { StartBackgroundJobSpec } from "@openrin/plugin-kernel/server";
import type { RinEnv } from "@openrin/server";
import { resolveMirrorBucket, resolveTaskQueue } from "@openrin/server/bindings";
import { isPublicFallbackTag, lookupAffectedPages } from "@openrin/server/input-provenance";
import {
  createBackgroundJob,
  findActiveJobByDedupeKey,
  scheduleDebouncedBackgroundJob,
} from "@openrin/server/task-manager";
import { markMirrorDirty } from "../mirror/storage.ts";
import { finishMirrorTaskIfLive } from "../mirror/task-job-sync.ts";
import {
  MIRROR_DEBOUNCE_DEPS_SECONDS,
  MIRROR_DEBOUNCE_FULL_SECONDS,
  MIRROR_DEBOUNCE_PLUGIN_SECONDS,
} from "../mirror/types.ts";
import type { MirrorSyncTaskData } from "./mirror-queue.ts";

/** Preserves i18n lookup for historical background_jobs rows in D1. */
const _LEGACY_MIRROR_TASK_TITLE_KEYS = [
  "adminSettings.mirrorTaskEntryTail",
  "adminSettings.mirrorTaskPlugin",
] as const;
void _LEGACY_MIRROR_TASK_TITLE_KEYS;
const mirrorJob = {
  type: "mirror:sync",
  pluginId: "r2-mirror",
  permission: "site:manage",
  retryable: true,
} as const;
const fullMirrorJob = {
  ...mirrorJob,
  dedupeKey: "mirror:full",
  title: "adminSettings.mirrorTaskFull",
};
const depsJobs = {
  api: {
    dedupeKey: "mirror:deps",
    delaySeconds: MIRROR_DEBOUNCE_DEPS_SECONDS,
    title: "adminSettings.mirrorTaskEntryHot",
  },
  queue: {
    dedupeKey: "mirror:queue:deps",
    delaySeconds: MIRROR_DEBOUNCE_PLUGIN_SECONDS,
    title: "adminSettings.mirrorTaskDeps",
  },
} as const;
export const fullSync = { scope: "full", tier: "full", trackProgress: true } as const;
export const adminSync = { pathname: "/api/v1/admin/mirror/sync", method: "POST" } as const;

type MutationOptions = Pick<MirrorSyncTaskData, "pathname" | "method" | "d1Bookmark">;

function bookmark(d1Bookmark?: string) {
  return d1Bookmark ? { d1Bookmark } : {};
}

export async function withFullMirrorJob<T>(
  db: D1Database | undefined,
  spec: Pick<StartBackgroundJobSpec, "id" | "status" | "meta" | "retryPayload" | "supersedeActive">,
  dispatch: (job: BackgroundJobDTO | null) => Promise<T>,
): Promise<T> {
  const job = db ? await createBackgroundJob(db, { ...fullMirrorJob, ...spec }) : null;
  try {
    return await dispatch(job);
  } catch (err) {
    await finishMirrorTaskIfLive(db, job?.id, job?.generation, "failed", {
      error: err instanceof Error ? err.message : String(err),
    });
    throw err;
  }
}

export function sendFullMirrorJob(
  db: D1Database | undefined,
  queue: Queue<unknown>,
  data: MirrorSyncTaskData & typeof fullSync,
  meta: { scope: "full"; reason?: string; source?: string },
  supersedeActive = true,
): Promise<boolean> {
  const id = crypto.randomUUID();
  const spec = { id, meta, supersedeActive, status: "queued", retryPayload: { ...data } } as const;
  return withFullMirrorJob(db, spec, async (job) => {
    if (!supersedeActive && job && job.id !== id) return false;
    await queue.send({
      type: "mirror:sync",
      data,
      ...(job ? { _job: { id: job.id, generation: job.generation, managed: true } } : {}),
    });
    return true;
  });
}

export async function enqueueMirrorFullDebounced(
  env: RinEnv,
  origin: string,
  reason: string,
  options: MutationOptions & { immediate?: boolean; supersedeActive?: boolean } = {},
): Promise<boolean> {
  const mirror = resolveMirrorBucket(env);
  const queue = resolveTaskQueue(env);
  if (!mirror || !queue) return false;
  await markMirrorDirty(mirror.bucket, reason).catch((err) =>
    console.warn("[mirror] markMirrorDirty failed:", err),
  );
  const { pathname = "/api/v1/admin/settings", method = "PATCH", d1Bookmark } = options;
  const data = { ...fullSync, origin, pathname, method, ...bookmark(d1Bookmark) };
  const meta = { scope: "full", reason } as const;
  const db = env.DB;
  if (db) {
    const now = new Date().toISOString();
    await db
      .prepare(
        `UPDATE background_jobs SET status = 'cancelled', retryable = 0,
        last_error = 'adminTasks.errSuperseded', finished_at = ?, updated_at = ?
       WHERE dedupe_key IN ('mirror:queue:deps', 'mirror:deps') AND status = 'scheduled'`,
      )
      .bind(now, now)
      .run();
  }
  if (!db || options.immediate) {
    return sendFullMirrorJob(db, queue.binding, data, meta, options.supersedeActive);
  }
  await scheduleDebouncedBackgroundJob(db, env, {
    ...fullMirrorJob,
    data,
    meta,
    delaySeconds: MIRROR_DEBOUNCE_FULL_SECONDS,
  });
  return true;
}

function mergePaths(previous: unknown, incoming: readonly string[]) {
  const paths: unknown[] = Array.isArray(previous) ? previous : [];
  const strings = paths.filter((path) => typeof path === "string");
  return [...new Set([...strings, ...incoming].map((path) => path.trim()).filter(Boolean))];
}

async function scheduleMirrorDeps(
  env: RinEnv,
  paths: readonly string[],
  request: MirrorSyncTaskData,
  source: keyof typeof depsJobs,
): Promise<boolean> {
  const unique = [...new Set(paths.filter(Boolean))];
  if (!unique.length) return false;
  const queue = resolveTaskQueue(env);
  if (!queue) return false;
  const data = { ...request, scope: "deps", paths: unique };
  if (!env.DB) {
    await queue.binding.send({ type: "mirror:sync", data });
    return true;
  }
  const full = await findActiveJobByDedupeKey(env.DB, "mirror:full");
  if (full?.status === "scheduled" || full?.status === "queued") return true;

  const spec = depsJobs[source];
  // Include pending paths in the retry payload, then merge concurrent updates into job metadata.
  const existing = await findActiveJobByDedupeKey(env.DB, spec.dedupeKey);
  if (existing?.status === "scheduled") data.paths = mergePaths(existing.meta.paths, unique);
  await scheduleDebouncedBackgroundJob(env.DB, env, {
    ...mirrorJob,
    ...spec,
    data,
    meta: { scope: "deps", paths: data.paths },
    mergeMeta: (prev, next) => ({ ...prev, ...next, paths: mergePaths(prev.paths, data.paths) }),
  }).catch((err) => {
    if (source === "api") throw err;
    console.warn("[mirror] queue deps sync failed:", err);
  });
  return true;
}

export function dispatchAffectedPathsSync(
  env: RinEnv,
  origin: string,
  paths: readonly string[],
  options: MutationOptions = {},
): Promise<boolean> {
  const { pathname = "/api/v1/admin/entries", method = "PUT", d1Bookmark } = options;
  const request = { origin, pathname, method, ...bookmark(d1Bookmark), tier: "hot" } as const;
  return scheduleMirrorDeps(env, paths, request, "api");
}

export async function dispatchQueueProvenance(
  env: RinEnv,
  origin: string,
  mutatedTags: readonly string[],
  structuralTables: readonly string[],
): Promise<void> {
  const full = async (reason: string) => {
    await enqueueMirrorFullDebounced(env, origin, reason).catch((err) =>
      console.warn("[mirror] queue full sync failed:", err),
    );
  };
  if (structuralTables.length) return full(`queue:${structuralTables.join(",")}`);
  if (!env.DB || !mutatedTags.length) return;
  const bucket = resolveMirrorBucket(env)?.bucket;
  const lookup = await lookupAffectedPages(env.DB, mutatedTags, 200, bucket);
  if (lookup.overflow) return full("queue:overflow");
  if (!lookup.hasIndex && mutatedTags.some(isPublicFallbackTag)) return full("queue:unindexed");
  const request = { origin, pathname: "/api/v1/admin/queue", method: "POST" };
  await scheduleMirrorDeps(env, lookup.paths, request, "queue");
}
