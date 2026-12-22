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
  type?: string;
  data?: MirrorSyncTaskData;
  _job?: BackgroundTaskJobEnvelope;
}

interface TrackedJobRef {
  id: string;
  generation?: number;
}

async function resolveLiveTaskEnvelope(
  db: D1Database | undefined,
  envJob: BackgroundTaskJobEnvelope | undefined,
): Promise<{ skip: boolean; jobId?: string; generation?: number; metaPaths?: string[] }> {
  if (!envJob?.id || !db) {
    return { skip: false, jobId: envJob?.id, generation: envJob?.generation };
  }
  const existing = await getJobById(db, envJob.id);
  if (!existing) return { skip: false };
  if (
    existing.status === "cancelled" ||
    existing.status === "completed" ||
    existing.status === "failed"
  ) {
    return { skip: true };
  }
  if (envJob.generation !== undefined && existing.generation > envJob.generation) {
    return { skip: true };
  }
  await markJobRunning(db, existing.id);
  const rawPaths = Array.isArray(existing.meta?.paths) ? existing.meta.paths : undefined;
  const metaPaths = rawPaths?.filter((p): p is string => typeof p === "string" && Boolean(p));
  return {
    skip: false,
    jobId: existing.id,
    generation: existing.generation,
    ...(metaPaths?.length ? { metaPaths } : {}),
  };
}

function isFinalQueueAttempt(msgs: readonly Message<unknown>[]): boolean {
  return msgs.some((m) => Number((m as { attempts?: number }).attempts ?? 1) >= 3);
}

async function finishTrackedJobs(
  db: D1Database | undefined,
  jobs: readonly TrackedJobRef[],
  status: "completed" | "failed",
  error?: string,
): Promise<void> {
  if (!db || jobs.length === 0) return;
  const seen = new Set<string>();
  for (const job of jobs) {
    if (seen.has(job.id)) continue;
    seen.add(job.id);
    await finishMirrorTaskIfLive(db, job.id, job.generation, status, error ? { error } : undefined);
  }
}

export async function processMirrorSyncMessages(
  mirrorSyncMessages: Array<Message<unknown>>,
  env: RinEnv,
): Promise<void> {
  const depsByOrigin = new Map<
    string,
    {
      origin: string;
      paths: Set<string>;
      structuralTables: Set<string>;
      d1Bookmark?: string;
      trackProgress?: boolean;
      startedAt?: string;
      taskJobId?: string;
      taskGeneration?: number;
      absorbedJobs: TrackedJobRef[];
      msgs: Array<Message<unknown>>;
    }
  >();

  const unsettledMessages: Array<Message<unknown>> = [];
  const allLiveJobs: TrackedJobRef[] = [];
  let hasFull = false;
  let fullOrigin = env.SITE_ORIGIN?.trim() || "";
  let fullBookmark: string | undefined;
  let fullTrackProgress = false;
  let fullStartedAt: string | undefined;
  let fullTaskJobId: string | undefined;
  let fullTaskGeneration: number | undefined;

  for (const msg of mirrorSyncMessages) {
    const body = msg.body as MirrorMessageBody | null;
    const data = body?.data ?? {};
    const origin = data.origin?.trim() || env.SITE_ORIGIN?.trim() || "";
    if (!origin) {
      msg.ack();
      continue;
    }

    let liveTask: Awaited<ReturnType<typeof resolveLiveTaskEnvelope>>;
    try {
      liveTask = await resolveLiveTaskEnvelope(env.DB, body?._job);
    } catch (err) {
      if (isD1QuotaError(err)) {
        console.error("[queue] Dropping mirror:sync message due to D1 quota limit:", err);
        msg.ack();
        continue;
      }
      console.error("[queue] Failed resolving mirror:sync task envelope:", err);
      msg.retry();
      continue;
    }
    if (liveTask.skip) {
      msg.ack();
      continue;
    }

    const isFull =
      data.scope === "full" || data.tier === "full" || Boolean(data.structuralTables?.length);
    const paths = [
      ...(Array.isArray(data.paths) ? data.paths : []),
      ...(liveTask.metaPaths ?? []),
    ].filter(Boolean);

    if (!isFull && paths.length === 0) {
      if (liveTask.jobId) {
        try {
          await finishMirrorTaskIfLive(env.DB, liveTask.jobId, liveTask.generation, "completed");
        } catch (err) {
          if (isD1QuotaError(err)) {
            console.error(
              "[queue] Dropping empty-path mirror:sync completion due to D1 quota limit:",
              err,
            );
            msg.ack();
            continue;
          }
          console.error("[queue] Failed finishing empty-path mirror:sync task:", err);
          msg.retry();
          continue;
        }
      }
      msg.ack();
      continue;
    }

    unsettledMessages.push(msg);
    if (liveTask.jobId) {
      allLiveJobs.push({ id: liveTask.jobId, generation: liveTask.generation });
    }

    if (isFull) {
      hasFull = true;
      fullOrigin = origin;
      if (data.d1Bookmark) fullBookmark = data.d1Bookmark;
      if (data.trackProgress) fullTrackProgress = true;
      if (data.startedAt) fullStartedAt = data.startedAt;
      if (liveTask.jobId) {
        fullTaskJobId = liveTask.jobId;
        fullTaskGeneration = liveTask.generation;
      }
      continue;
    }

    const existing = depsByOrigin.get(origin);
    if (existing) {
      for (const p of paths) existing.paths.add(p);
      for (const st of data.structuralTables ?? []) existing.structuralTables.add(st);
      if (data.d1Bookmark) existing.d1Bookmark = data.d1Bookmark;
      if (data.trackProgress) existing.trackProgress = true;
      if (data.startedAt) existing.startedAt = data.startedAt;
      if (liveTask.jobId) {
        if (existing.taskJobId && existing.taskJobId !== liveTask.jobId) {
          existing.absorbedJobs.push({
            id: existing.taskJobId,
            generation: existing.taskGeneration,
          });
        }
        existing.taskJobId = liveTask.jobId;
        existing.taskGeneration = liveTask.generation;
      }
      existing.msgs.push(msg);
    } else {
      depsByOrigin.set(origin, {
        origin,
        paths: new Set(paths),
        structuralTables: new Set(data.structuralTables ?? []),
        d1Bookmark: data.d1Bookmark,
        trackProgress: data.trackProgress,
        startedAt: data.startedAt,
        taskJobId: liveTask.jobId,
        taskGeneration: liveTask.generation,
        absorbedJobs: [],
        msgs: [msg],
      });
    }
  }

  if (hasFull && fullOrigin) {
    const absorbedByFull = allLiveJobs.filter((j) => j.id !== fullTaskJobId);
    try {
      await dispatchMirrorSyncChunked(
        env,
        fullOrigin,
        { scope: "full", tier: "full" },
        {
          d1Bookmark: fullBookmark,
          trackProgress: fullTrackProgress,
          startedAt: fullStartedAt,
          taskJobId: fullTaskJobId,
          taskGeneration: fullTaskGeneration,
        },
      );
      await finishTrackedJobs(env.DB, absorbedByFull, "completed");
      for (const msg of unsettledMessages) msg.ack();
    } catch (err) {
      if (isD1QuotaError(err)) {
        console.error("[queue] Dropping mirror:sync full due to D1 quota limit:", err);
        for (const msg of unsettledMessages) msg.ack();
        return;
      }
      console.error("[queue] mirror:sync full failed:", err);
      if (isFinalQueueAttempt(unsettledMessages)) {
        await finishTrackedJobs(
          env.DB,
          allLiveJobs,
          "failed",
          err instanceof Error ? err.message : String(err),
        ).catch((dbErr) => {
          console.error("[queue] Failed to mark mirror job failed:", dbErr);
        });
      }
      for (const msg of unsettledMessages) msg.retry();
    }
    return;
  }

  for (const group of depsByOrigin.values()) {
    const hint: MirrorMutationHint = {
      scope: "deps",
      paths: [...group.paths],
      ...(group.structuralTables.size > 0 ? { structuralTables: [...group.structuralTables] } : {}),
    };
    try {
      await dispatchMirrorSyncChunked(env, group.origin, hint, {
        d1Bookmark: group.d1Bookmark,
        trackProgress: group.trackProgress,
        startedAt: group.startedAt,
        taskJobId: group.taskJobId,
        taskGeneration: group.taskGeneration,
      });
      await finishTrackedJobs(env.DB, group.absorbedJobs, "completed");
      for (const msg of group.msgs) msg.ack();
    } catch (err) {
      if (isD1QuotaError(err)) {
        console.error("[queue] Dropping mirror:sync deps due to D1 quota limit:", err);
        for (const msg of group.msgs) msg.ack();
        continue;
      }
      console.error("[queue] mirror:sync deps failed:", err);
      if (isFinalQueueAttempt(group.msgs)) {
        const failedJobs = group.taskJobId
          ? [{ id: group.taskJobId, generation: group.taskGeneration }, ...group.absorbedJobs]
          : group.absorbedJobs;
        await finishTrackedJobs(
          env.DB,
          failedJobs,
          "failed",
          err instanceof Error ? err.message : String(err),
        ).catch((dbErr) => {
          console.error("[queue] Failed to mark mirror job failed:", dbErr);
        });
      }
      for (const msg of group.msgs) msg.retry();
    }
  }
}
