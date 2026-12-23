import type { BackgroundJobDTO } from "@openrin/contracts";
import type { StartBackgroundJobSpec } from "@openrin/plugin-kernel/server";
import type { RinEnv } from "@openrin/server";
import { resolveMirrorBucket, resolveTaskQueue } from "@openrin/server/bindings";
import { isPublicFallbackTag, lookupAffectedPages } from "@openrin/server/input-provenance";
import { createBackgroundJob } from "@openrin/server/task-manager";
import { isGlobalStructure } from "../mirror/plan.ts";
import {
  markMirrorDirty,
  readDepsState,
  readMirrorManifest,
  resolveMirrorDb,
} from "../mirror/storage.ts";
import { detachFailedMirrorJobs, finishMirrorTaskIfLive } from "../mirror/task-job-sync.ts";
import {
  MIRROR_DEBOUNCE_DEPS_SECONDS,
  MIRROR_DEBOUNCE_FULL_SECONDS,
  MIRROR_DEBOUNCE_PLUGIN_SECONDS,
} from "../mirror/types.ts";
import { boundedIntent, mergeMirrorIntent } from "./mirror-intent.ts";
import type { MirrorSyncTaskData } from "./mirror-queue.ts";
import { MAX_SCHEDULE_ATTEMPTS, mirrorJob, scheduleMirrorJob } from "./mirror-schedule.ts";

/** Preserves i18n lookup for historical background_jobs rows in D1. */
const _LEGACY_MIRROR_TASK_TITLE_KEYS = [
  "adminSettings.mirrorTaskEntryTail",
  "adminSettings.mirrorTaskPlugin",
] as const;
void _LEGACY_MIRROR_TASK_TITLE_KEYS;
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
    dedupeKey: "mirror:deps",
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
  const intent = boundedIntent({ ...spec.meta, ...spec.retryPayload, ...fullSync });
  let job: BackgroundJobDTO | null = null;
  if (db) {
    const id = spec.id ?? crypto.randomUUID();
    await detachFailedMirrorJobs(db, fullMirrorJob.dedupeKey).run();
    for (let attempt = 0; attempt <= MAX_SCHEDULE_ATTEMPTS; attempt++) {
      job = await createBackgroundJob(db, {
        ...fullMirrorJob,
        ...(attempt === MAX_SCHEDULE_ATTEMPTS ? { dedupeKey: null } : {}),
        ...spec,
        id,
        supersedeActive: false,
        meta: intent,
        retryPayload: intent,
      });
      if (!job) throw new Error("Could not track mirror publication");
      if (job.id === id || !spec.supersedeActive) break;
      if (attempt >= MAX_SCHEDULE_ATTEMPTS) throw new Error("Could not track mirror recovery");
      // Never cancel an in-flight publisher. Release its dedupe slot for the successor.
      const now = new Date().toISOString();
      await db
        .prepare(`UPDATE background_jobs SET
        dedupe_key = CASE WHEN status = 'running' THEN NULL ELSE dedupe_key END,
        status = CASE WHEN status = 'running' THEN status ELSE 'cancelled' END,
        retryable = CASE WHEN status = 'running' THEN retryable ELSE 0 END,
        last_error = CASE WHEN status = 'running' THEN last_error ELSE 'adminTasks.errSuperseded' END,
        finished_at = CASE WHEN status = 'running' THEN NULL ELSE ? END, updated_at = ?
        WHERE id = ? AND generation = ? AND status IN ('scheduled','queued','running')`)
        .bind(now, now, job.id, job.generation)
        .run();
    }
  }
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
  if (!db) return sendFullMirrorJob(db, queue.binding, data, meta, options.supersedeActive);
  const sent = options.immediate
    ? await sendFullMirrorJob(db, queue.binding, data, meta, options.supersedeActive)
    : await scheduleMirrorJob(
        db,
        queue.binding,
        { ...fullMirrorJob, delaySeconds: MIRROR_DEBOUNCE_FULL_SECONDS },
        { ...data, reason },
      );
  if (sent) {
    const now = new Date().toISOString();
    await db
      .prepare(
        `UPDATE background_jobs SET status = 'cancelled', retryable = 0,
        last_error = 'adminTasks.errSuperseded', finished_at = ?, updated_at = ?
       WHERE dedupe_key IN ('mirror:queue:deps', 'mirror:deps') AND status = 'scheduled'
       AND EXISTS (SELECT 1 FROM background_jobs WHERE dedupe_key = 'mirror:full' AND status IN ('scheduled','queued'))`,
      )
      .bind(now, now)
      .run();
  }
  return sent;
}

export async function canReconcile(env: RinEnv, structuralTables: readonly string[]) {
  const bucket = resolveMirrorBucket(env)?.bucket;
  if (!env.DB || !bucket || structuralTables.some(isGlobalStructure)) return false;
  const [manifest, indexed] = await Promise.all([
    readMirrorManifest(bucket),
    readDepsState(bucket),
  ]);
  return Boolean(manifest?.keys.length && indexed === "valid");
}

async function scheduleMirrorDeps(
  env: RinEnv,
  paths: readonly string[],
  request: MirrorSyncTaskData,
  source: keyof typeof depsJobs,
): Promise<boolean> {
  const hint = mergeMirrorIntent({ ...request, paths: [...paths] });
  if (!hint.paths?.length && !hint.structuralTables?.length && !hint.targets?.length) return false;
  const queue = resolveTaskQueue(env);
  if (!queue) return false;
  const data = boundedIntent({ ...request, ...hint });
  if (!env.DB) {
    await queue.binding.send({ type: "mirror:sync", data });
    return true;
  }
  return scheduleMirrorJob(env.DB, queue.binding, depsJobs[source], data);
}

export function mutationTargets(tags: readonly string[]) {
  return tags.filter(
    (tag) =>
      tag === "entries:list" ||
      /^(entry|category|tag|media|moment|friend|comments:entry):[1-9]\d*$/.test(tag),
  );
}

export function dispatchAffectedPathsSync(
  env: RinEnv,
  origin: string,
  paths: readonly string[],
  options: MutationOptions & Pick<MirrorSyncTaskData, "structuralTables" | "targets"> = {},
): Promise<boolean> {
  const { pathname = "/api/v1/admin/entries", method = "PUT", d1Bookmark } = options;
  const request = {
    origin,
    pathname,
    method,
    ...bookmark(d1Bookmark),
    structuralTables: options.structuralTables,
    targets: options.targets,
    tier: "hot",
  } as const;
  return scheduleMirrorDeps(env, paths, request, "api");
}

export async function hasMirrorPublisher(db: D1Database) {
  return Boolean(
    await db
      .prepare(`SELECT 1 FROM background_jobs WHERE status = 'running'
    AND type = 'mirror:sync' AND phase = 'mirror:publishing' LIMIT 1`)
      .first(),
  );
}

export async function dispatchQueueProvenance(
  env: RinEnv,
  origin: string,
  mutatedTags: readonly string[],
  structuralTables: readonly string[],
): Promise<void> {
  const full = async (reason: string) => {
    await enqueueMirrorFullDebounced(env, origin, reason, { d1Bookmark: "first-primary" });
  };
  if (structuralTables.length && !(await canReconcile(env, structuralTables)))
    return full(`queue:${structuralTables.join(",")}`);
  if (!env.DB || (!mutatedTags.length && !structuralTables.length)) return;
  const bucket = resolveMirrorBucket(env)?.bucket;
  const publishing =
    !structuralTables.length &&
    mutatedTags.some(isPublicFallbackTag) &&
    (await hasMirrorPublisher(env.DB));
  const lookup = await lookupAffectedPages(env.DB, mutatedTags, 200, bucket);
  if (lookup.overflow) return full("queue:overflow");
  const targets = publishing
    ? mutatedTags.filter(isPublicFallbackTag)
    : mutationTargets(mutatedTags);
  const tables = [...structuralTables];
  // Compilation can finish before the first publication has indexed the entry.
  // Only suppress a miss when every target is known to still be private.
  if (
    !structuralTables.length &&
    !lookup.paths.length &&
    mutatedTags.every((tag) => /^entry:\d+$/.test(tag))
  ) {
    const ids = [...new Set(mutatedTags.map((tag) => Number(tag.slice(6))))];
    const rows = await resolveMirrorDb(env, "first-primary")
      .prepare("SELECT id, status FROM entries WHERE id IN (SELECT value FROM json_each(?))")
      .bind(JSON.stringify(ids))
      .all<{ id: number; status: string }>();
    if (
      rows.results.length === ids.length &&
      rows.results.every((row) => row.status !== "published")
    )
      return;
    if (rows.results.some((row) => row.status === "published")) {
      if (!(await canReconcile(env, ["entries"]))) return full("queue:unindexed");
      tables.push("entries");
    }
  }
  if (!lookup.hasIndex && mutatedTags.some(isPublicFallbackTag)) return full("queue:unindexed");
  if (!lookup.paths.length && !tables.length && !publishing) {
    if (
      bucket &&
      mutatedTags.some(isPublicFallbackTag) &&
      (await readDepsState(bucket)) === "malformed"
    )
      return full("queue:unindexed");
    return;
  }
  const request = {
    origin,
    pathname: "/api/v1/admin/queue",
    method: "POST",
    d1Bookmark: "first-primary",
    structuralTables: tables,
    targets,
  };
  await scheduleMirrorDeps(env, lookup.paths, request, "queue");
}
