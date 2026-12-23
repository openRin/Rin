import { createBackgroundJob, findActiveJobByDedupeKey } from "@openrin/server/task-manager";
import { safeJsonParse } from "@openrin/server/utils";
import { finishMirrorTaskIfLive } from "../mirror/task-job-sync.ts";
import { boundedIntent, mergeMirrorIntent } from "./mirror-intent.ts";
import type { MirrorSyncTaskData } from "./mirror-queue.ts";

export const mirrorJob = {
  type: "mirror:sync",
  pluginId: "r2-mirror",
  permission: "site:manage",
  retryable: true,
} as const;

interface Schedule {
  dedupeKey: string;
  title: string;
  delaySeconds: number;
}

export async function scheduleMirrorJob(
  db: D1Database,
  queue: Queue<unknown>,
  spec: Schedule,
  request: MirrorSyncTaskData & { reason?: string },
) {
  const { dedupeKey, delaySeconds } = spec;
  for (;;) {
    const existing = await findActiveJobByDedupeKey(db, dedupeKey);
    if (existing?.status === "running") {
      // A publisher owns its snapshot until finalization. Free only the scheduling slot.
      await db
        .prepare(`UPDATE background_jobs SET dedupe_key = NULL
        WHERE id = ? AND generation = ? AND status = 'running' AND dedupe_key = ?`)
        .bind(existing.id, existing.generation, dedupeKey)
        .run();
      continue;
    }
    const now = Date.now();
    const runAfter = new Date(now + delaySeconds * 1000).toISOString();
    // Older jobs could have different paths in the two columns. Recover both before CAS.
    const retry = existing
      ? await db
          .prepare("SELECT retry_payload_json FROM background_jobs WHERE id = ? AND generation = ?")
          .bind(existing.id, existing.generation)
          .first<string>("retry_payload_json")
      : null;
    const prior = retry ? safeJsonParse<MirrorSyncTaskData>(retry, { scope: "full" }) : {};
    const intent = mergeMirrorIntent(existing?.meta ?? {}, prior, request);
    const data = boundedIntent({
      origin: request.origin,
      pathname: request.pathname,
      method: request.method,
      ...(request.reason ? { reason: request.reason } : {}),
      ...(intent.scope === "full" ? { trackProgress: true } : { tier: request.tier }),
      ...intent,
    });
    let job: { id: string; generation: number } | null;
    if (existing) {
      const json = JSON.stringify(data);
      job = await db
        .prepare(`UPDATE background_jobs SET generation = CAST(generation AS INTEGER) + 1,
        status = 'scheduled', run_after = ?, meta_json = ?, retry_payload_json = ?, retryable = 1, updated_at = ?
        WHERE id = ? AND generation = ? AND status IN ('scheduled', 'queued') RETURNING id, generation`)
        .bind(runAfter, json, json, new Date(now).toISOString(), existing.id, existing.generation)
        .first<{ id: string; generation: number }>();
      if (!job) continue;
    } else {
      const id = crypto.randomUUID();
      job = await createBackgroundJob(db, {
        ...mirrorJob,
        ...spec,
        id,
        status: "scheduled",
        runAfter,
        meta: data,
        retryPayload: data,
      });
      // A simultaneous INSERT returns the winner. Re-read and merge instead of borrowing its generation.
      if (job && job.id !== id) continue;
    }
    try {
      await queue.send(
        {
          type: mirrorJob.type,
          data,
          ...(job ? { _job: { id: job.id, generation: job.generation, managed: true } } : {}),
        },
        { delaySeconds },
      );
    } catch (err) {
      await finishMirrorTaskIfLive(db, job?.id, job?.generation, "failed", { error: String(err) });
      throw err;
    }
    return true;
  }
}
