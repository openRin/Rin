import type { RinEnv } from "@openrin/server";
import { resolveMirrorBucket, resolveTaskQueue } from "@openrin/server/bindings";
import { isD1ReadOnlyOrQuotaError } from "@openrin/server/errors";
import { getJobById } from "@openrin/server/task-manager";
import type { BackgroundTaskJobEnvelope } from "@openrin/server/task-queue";
import { getWorkerAssetManifestHash, retryMessageWithDelay } from "../mirror/asset-fingerprint.ts";
import { markMirrorDirty } from "../mirror/storage.ts";
import { finishMirrorTaskIfLive } from "../mirror/task-job-sync.ts";
import type { MirrorMutationHint, MirrorRenderBatchPayload } from "../mirror/types.ts";
import { dispatchMirrorSyncChunked } from "./mirror.ts";
import { mergeMirrorIntent } from "./mirror-intent.ts";

export interface MirrorSyncTaskData
  extends Partial<MirrorRenderBatchPayload>,
    Partial<MirrorMutationHint> {
  pathname?: string;
  method?: string;
}

interface MirrorMessageBody {
  data?: MirrorSyncTaskData;
  _job?: BackgroundTaskJobEnvelope;
  deferrals?: number;
}

interface PendingSync {
  message: Message<unknown>;
  origin: string;
  full: boolean;
  data: MirrorSyncTaskData;
  job: BackgroundTaskJobEnvelope | undefined;
}

async function resolveLiveTask(
  db: D1Database | undefined,
  job: BackgroundTaskJobEnvelope | undefined,
): Promise<{ job?: BackgroundTaskJobEnvelope; meta: MirrorSyncTaskData } | undefined> {
  if (!db || !job?.id) return { job, meta: {} };
  const existing = await getJobById(db, job.id);
  // Only legacy, unmanaged payloads can outlive their job record.
  if (!existing) return job.managed ? undefined : { meta: {} };
  if (["cancelled", "completed", "failed"].includes(existing.status)) return;
  if (existing.status === "running" && existing.phase === "mirror:publishing") return;
  if (job.generation !== undefined && existing.generation !== job.generation) return;
  return {
    job: { id: existing.id, generation: existing.generation },
    meta:
      job.managed && !existing.dedupeKey
        ? { ...existing.meta, d1Bookmark: "first-primary" }
        : existing.meta,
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

  const { job, meta } = task;
  const intent = mergeMirrorIntent(data, meta);
  const full = intent.scope === "full";
  if (
    !full &&
    !intent.paths?.length &&
    !intent.structuralTables?.length &&
    !intent.targets?.length
  ) {
    if (job?.id) {
      await finishMirrorTaskIfLive(env.DB, job.id, job.generation, "completed");
    }
    return;
  }
  return { message, origin, full, data: { ...data, ...intent }, job };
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
  if (isD1ReadOnlyOrQuotaError(error)) {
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
  let { trackProgress, startedAt, expectedAssetsHash, deployAssetsFingerprint } = defaults.data;
  const origin = first.origin;
  let primary = defaults.job;
  const jobs: BackgroundTaskJobEnvelope[] = [];
  const { d1Bookmark, ...hint } = mergeMirrorIntent(...group.map((sync) => sync.data));

  for (const sync of group) {
    const { data, job } = sync;
    // Full syncs absorb every job, but only full messages supply dispatch metadata.
    if (full) {
      if (job?.id) jobs.push(job);
      if (!sync.full) continue;
    }
    if (data.trackProgress) trackProgress = true;
    if (data.startedAt) startedAt = data.startedAt;
    if (data.expectedAssetsHash) expectedAssetsHash = data.expectedAssetsHash;
    if (data.deployAssetsFingerprint) deployAssetsFingerprint = data.deployAssetsFingerprint;
    if (!job?.id) continue;
    if (!full && primary?.id && primary.id !== job.id) {
      jobs.push(primary);
    }
    primary = job;
  }

  // Preserve failure order: full jobs in queue order, deps primary first.
  if (!full && primary?.id) jobs.unshift(primary);
  // Even a legacy untracked full can use a live group member as its publication fence.
  primary ??= jobs.at(-1);
  const options = {
    d1Bookmark,
    trackProgress,
    startedAt,
    expectedAssetsHash,
    deployAssetsFingerprint,
    taskJobId: primary?.id,
    taskGeneration: primary?.generation,
  };
  return { origin, hint, options, jobs };
}

async function dispatchGroup(env: RinEnv, group: PendingSync[], full: boolean): Promise<void> {
  const { origin, hint, options, jobs } = planDispatch(group, full);
  if (options.expectedAssetsHash) {
    const workerHash = await getWorkerAssetManifestHash();
    if (workerHash && workerHash !== options.expectedAssetsHash) {
      console.warn(
        `[queue] Deferring mirror:sync on stale Worker isolate (have=${workerHash.slice(0, 12)}, want=${options.expectedAssetsHash.slice(0, 12)})`,
      );
      const exhausted = group.every(
        (sync) => Number((sync.message as { attempts?: number }).attempts ?? 1) >= 6,
      );
      if (!exhausted) {
        for (const { message } of group) retryMessageWithDelay(message, 10);
        return;
      }
      const bucket = resolveMirrorBucket(env)?.bucket;
      if (bucket) await markMirrorDirty(bucket, "deploy:stale-worker-isolate").catch(() => {});
      await finishTrackedJobs(env.DB, jobs, "failed", "Stale worker isolate asset manifest");
      for (const { message } of group) message.ack();
      return;
    }
  }
  let action: "ack" | "retry" = "ack";
  try {
    const absorbed = [
      ...new Map(
        jobs.filter((job) => job.id !== options.taskJobId).map((job) => [job.id, job]),
      ).values(),
    ];
    const result = await dispatchMirrorSyncChunked(env, origin, hint, {
      ...options,
      ...(absorbed.length ? { absorbedJobs: absorbed } : {}),
    });
    if (result.busy) {
      const queue = resolveTaskQueue(env);
      if (!queue) throw new Error("TASK_QUEUE required to defer mirror publication");
      for (const { message, job } of group) {
        const body = message.body as MirrorMessageBody;
        const count = body.deferrals ?? 0;
        if (count >= 12) {
          await finishMirrorTaskIfLive(env.DB, job?.id, job?.generation, "failed", {
            error: "Mirror publisher busy",
          });
          continue;
        }
        await queue.binding.send(
          { ...body, deferrals: count + 1 },
          { delaySeconds: Math.min(120, 5 * 2 ** count) },
        );
      }
    } else if (result.skipped) {
      // Superseded no-op: ack cleanly without deferring/re-enqueueing.
      if (absorbed.length) {
        await finishTrackedJobs(env.DB, absorbed, "completed");
      }
    } else if (!result.queued)
      await finishTrackedJobs(env.DB, absorbed, result.failed ? "failed" : "completed");
  } catch (error) {
    action = failureAction(error, hint.scope);
    if (jobs.length) {
      const stillRetrying = new Set<string>();
      for (const { job, message } of group) {
        if (
          action === "retry" &&
          job?.id &&
          Number((message as { attempts?: number }).attempts ?? 1) < 3
        ) {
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
      const job = (message.body as MirrorMessageBody | null)?._job;
      if (job?.managed && (action === "ack" || message.attempts >= 3)) {
        await finishMirrorTaskIfLive(env.DB, job.id, job.generation, "failed", {
          error: String(error),
        }).catch((err) => console.error("[queue] Failed to close mirror job:", err));
      }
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
