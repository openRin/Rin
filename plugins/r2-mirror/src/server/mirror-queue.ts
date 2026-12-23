import type { R2CacheConfig } from "@openrin/contracts";
import type { RinEnv } from "@openrin/server";
import { isD1QuotaError } from "@openrin/server/errors";
import { getJobById, markJobRunning } from "@openrin/server/task-manager";
import type { BackgroundTaskJobEnvelope } from "@openrin/server/task-queue";
import { finishMirrorTaskIfLive } from "../mirror/task-job-sync.ts";
import { dispatchMirrorSyncChunked, type MirrorMutationHint } from "./mirror.ts";

export interface MirrorSyncTaskData {
  origin?: string;
  pathname?: string;
  method?: string;
  scope?: "full" | "deps";
  paths?: string[];
  structuralTables?: string[];
  tier?: "hot" | "tail" | "full";
  d1Bookmark?: string;
  trackProgress?: boolean;
  startedAt?: string;
  jobId?: string;
  offset?: number;
  chunkIndex?: number;
  totalChunks?: number;
  prevHashes?: Record<string, string>;
  totalPaths?: number;
  initialOffset?: number;
  r2Cache?: R2CacheConfig;
  taskJobId?: string;
  taskGeneration?: number;
}

interface MirrorMessageBody {
  data?: MirrorSyncTaskData;
  _job?: BackgroundTaskJobEnvelope;
}

interface PendingSync {
  message: Message<unknown>;
  origin: string;
  full: boolean;
  data: MirrorSyncTaskData;
  paths: string[];
  job: BackgroundTaskJobEnvelope | undefined;
}

async function resolveLiveTask(
  db: D1Database | undefined,
  job: BackgroundTaskJobEnvelope | undefined,
): Promise<{ job?: BackgroundTaskJobEnvelope; metaPaths: string[] } | undefined> {
  if (!db || !job?.id) return { job, metaPaths: [] };
  const existing = await getJobById(db, job.id);
  // A missing job still dispatches the payload without tracking it.
  if (!existing) return { metaPaths: [] };
  if (["cancelled", "completed", "failed"].includes(existing.status)) return;
  if (job.generation !== undefined && existing.generation > job.generation) return;

  await markJobRunning(db, existing.id);
  const paths = existing.meta?.paths;
  return {
    job: { id: existing.id, generation: existing.generation },
    metaPaths: Array.isArray(paths) ? paths.filter((path) => typeof path === "string") : [],
  };
}

async function prepareSync(
  message: Message<unknown>,
  env: RinEnv,
): Promise<PendingSync | undefined> {
  const body = message.body as MirrorMessageBody | null;
  const data = body?.data ?? {};
  const origin = data.origin?.trim() || env.SITE_ORIGIN?.trim();
  if (!origin) return;

  const task = await resolveLiveTask(env.DB, body?._job);
  if (!task) return;

  const { job, metaPaths } = task;
  const full =
    data.scope === "full" || data.tier === "full" || Boolean(data.structuralTables?.length);
  const paths = [...(Array.isArray(data.paths) ? data.paths : []), ...metaPaths].filter(Boolean);
  if (!full && paths.length === 0) {
    if (job?.id) {
      await finishMirrorTaskIfLive(env.DB, job.id, job.generation, "completed");
    }
    return;
  }
  return { message, origin, full, data, paths, job };
}

async function finishTrackedJobs(
  db: D1Database | undefined,
  jobs: readonly BackgroundTaskJobEnvelope[],
  status: "completed" | "failed",
  error?: string,
): Promise<void> {
  if (!db) return;
  const seen = new Set<string>();
  for (const job of jobs) {
    if (seen.has(job.id)) continue;
    seen.add(job.id);
    await finishMirrorTaskIfLive(db, job.id, job.generation, status, error ? { error } : undefined);
  }
}

function failureAction(error: unknown, operation: string): "ack" | "retry" {
  if (isD1QuotaError(error)) {
    console.error(`[queue] Dropping mirror:sync ${operation} due to D1 quota limit:`, error);
    return "ack";
  }
  console.error(`[queue] mirror:sync ${operation} failed:`, error);
  return "retry";
}

function planDispatch(group: PendingSync[], full: boolean) {
  const first = group[0]!;
  const defaults: Pick<PendingSync, "data" | "job"> = full
    ? { data: { trackProgress: false }, job: undefined }
    : first;
  let { d1Bookmark, trackProgress, startedAt } = defaults.data;
  const origin = first.origin;
  let primary = defaults.job;
  const jobs: BackgroundTaskJobEnvelope[] = [];
  const paths = new Set<string>();

  for (const sync of group) {
    const { data, job } = sync;
    // Full syncs absorb every job, but only full messages supply dispatch metadata.
    if (full) {
      if (job?.id) jobs.push(job);
      if (!sync.full) continue;
    } else {
      for (const path of sync.paths) paths.add(path);
    }

    if (data.d1Bookmark) d1Bookmark = data.d1Bookmark;
    if (data.trackProgress) trackProgress = true;
    if (data.startedAt) startedAt = data.startedAt;
    if (!job?.id) continue;
    if (!full && primary?.id && primary.id !== job.id) {
      jobs.push(primary);
    }
    primary = job;
  }

  // Preserve failure order: full jobs in queue order, deps primary first.
  if (!full && primary?.id) jobs.unshift(primary);
  const hint: MirrorMutationHint = full
    ? { scope: "full", tier: "full" }
    : { scope: "deps", paths: [...paths] };
  const options = {
    d1Bookmark,
    trackProgress,
    startedAt,
    taskJobId: primary?.id,
    taskGeneration: primary?.generation,
  };
  return { origin, hint, options, jobs };
}

async function dispatchGroup(env: RinEnv, group: PendingSync[], full: boolean): Promise<void> {
  const { origin, hint, options, jobs } = planDispatch(group, full);
  let action: "ack" | "retry" = "ack";
  try {
    await dispatchMirrorSyncChunked(env, origin, hint, options);
    const absorbed = jobs.filter((job) => job.id !== options.taskJobId);
    await finishTrackedJobs(env.DB, absorbed, "completed");
  } catch (error) {
    action = failureAction(error, hint.scope);
    if (action === "retry") {
      const stillRetrying = new Set<string>();
      for (const { job, message } of group) {
        if (job?.id && Number((message as { attempts?: number }).attempts ?? 1) < 3) {
          stillRetrying.add(job.id);
        }
      }
      const exhausted = jobs.filter((job) => !stillRetrying.has(job.id));
      if (exhausted.length > 0) {
        const reason = error instanceof Error ? error.message : String(error);
        await finishTrackedJobs(env.DB, exhausted, "failed", reason).catch((dbError) => {
          console.error("[queue] Failed to mark mirror job failed:", dbError);
        });
      }
    }
  }
  for (const { message } of group) {
    message[action]();
  }
}

export async function processMirrorSyncMessages(
  mirrorSyncMessages: Array<Message<unknown>>,
  env: RinEnv,
): Promise<void> {
  const pending: PendingSync[] = [];
  for (const message of mirrorSyncMessages) {
    let sync: PendingSync | undefined;
    try {
      sync = await prepareSync(message, env);
    } catch (error) {
      const action = failureAction(error, "preparation");
      message[action]();
      continue;
    }
    if (sync) {
      pending.push(sync);
    } else {
      message.ack();
    }
  }

  for (const group of Map.groupBy(pending, (sync) => sync.origin).values()) {
    await dispatchGroup(
      env,
      group,
      group.some((sync) => sync.full),
    );
  }
}
