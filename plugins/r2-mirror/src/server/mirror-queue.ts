import type { R2CacheConfig } from "@openrin/contracts";
import type { RinEnv } from "@openrin/server";
import { getJobById, markJobRunning } from "@openrin/server/task-manager";
import type { BackgroundTaskJobEnvelope } from "@openrin/server/task-queue";
import { finishMirrorTaskIfLive } from "../mirror/task-job-sync.ts";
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
  tier?: "hot" | "tail" | "full";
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
): Promise<{ skip: boolean; jobId?: string; generation?: number; metaEntryIds?: number[] }> {
  if (!envJob?.id || !db) {
    return { skip: false, jobId: envJob?.id, generation: envJob?.generation };
  }
  const existing = await getJobById(db, envJob.id);
  if (!existing) {
    return { skip: false };
  }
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
  const rawIds = Array.isArray(existing.meta?.entryIds) ? existing.meta.entryIds : undefined;
  const metaEntryIds = rawIds
    ?.map((n) => Number(n))
    .filter((n) => Number.isSafeInteger(n) && n > 0);
  return {
    skip: false,
    jobId: existing.id,
    generation: existing.generation,
    ...(metaEntryIds?.length ? { metaEntryIds } : {}),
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
  const deduped = new Map<
    string,
    {
      origin: string;
      hint: MirrorMutationHint;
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

    const liveTask = await resolveLiveTaskEnvelope(env.DB, body?._job);
    if (liveTask.skip) {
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
    const combinedIds = [
      ...(Array.isArray(data.entryIds) ? data.entryIds : []),
      ...(liveTask.metaEntryIds ?? []),
    ].filter((id) => Number.isSafeInteger(id) && id > 0);
    if (combinedIds.length > 0 && (hint.scope === "entry" || hint.scope === "comment")) {
      hint = { ...hint, entryIds: [...new Set(combinedIds)] };
    }
    if (data.tier) {
      hint = { ...hint, tier: data.tier };
    }
    if (isNoOpMirrorHint(hint)) {
      if (liveTask.jobId) {
        await finishMirrorTaskIfLive(env.DB, liveTask.jobId, liveTask.generation, "completed");
      }
      msg.ack();
      continue;
    }

    unsettledMessages.push(msg);
    if (liveTask.jobId) {
      allLiveJobs.push({ id: liveTask.jobId, generation: liveTask.generation });
    }

    if (hint.scope === "full") {
      hasFull = true;
      fullOrigin = origin;
      if (data.d1Bookmark) fullBookmark = data.d1Bookmark;
      if (data.trackProgress) fullTrackProgress = true;
      if (data.startedAt) fullStartedAt = data.startedAt;
      if (liveTask.jobId) {
        fullTaskJobId = liveTask.jobId;
        fullTaskGeneration = liveTask.generation;
      }
    }
    const normalizedIds = hint.entryIds?.length
      ? [...new Set(hint.entryIds)].sort((a, b) => a - b)
      : hint.entryId
        ? [hint.entryId]
        : [];
    const key = `${origin}|${hint.scope}|${hint.tier ?? ""}|${hint.pluginId ?? ""}|${normalizedIds.join(",")}`;
    const existing = deduped.get(key);
    if (existing) {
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
      deduped.set(key, {
        origin,
        hint,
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
      console.error("[queue] mirror:sync full failed:", err);
      if (isFinalQueueAttempt(unsettledMessages)) {
        const errMsg = err instanceof Error ? err.message : String(err);
        await finishTrackedJobs(env.DB, allLiveJobs, "failed", errMsg);
      }
      for (const msg of unsettledMessages) msg.retry();
    }
    return;
  }

  for (const group of deduped.values()) {
    try {
      await dispatchMirrorSyncChunked(env, group.origin, group.hint, {
        d1Bookmark: group.d1Bookmark,
        trackProgress: group.trackProgress,
        startedAt: group.startedAt,
        taskJobId: group.taskJobId,
        taskGeneration: group.taskGeneration,
      });
      await finishTrackedJobs(env.DB, group.absorbedJobs, "completed");
      for (const msg of group.msgs) msg.ack();
    } catch (err) {
      console.error("[queue] mirror:sync failed:", err);
      if (isFinalQueueAttempt(group.msgs)) {
        const errMsg = err instanceof Error ? err.message : String(err);
        const failedJobs = group.taskJobId
          ? [{ id: group.taskJobId, generation: group.taskGeneration }, ...group.absorbedJobs]
          : group.absorbedJobs;
        await finishTrackedJobs(env.DB, failedJobs, "failed", errMsg);
      }
      for (const msg of group.msgs) msg.retry();
    }
  }
}
