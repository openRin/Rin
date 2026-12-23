import { createBackgroundJob } from "@openrin/server/task-manager";
import { safeJsonParse } from "@openrin/server/utils";
import { detachFailedMirrorJobs, finishMirrorTaskIfLive } from "../mirror/task-job-sync.ts";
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

interface Active {
  id: string;
  generation: number;
  dedupe_key: string;
  status: string;
  meta_json: string;
  retry_payload_json: string | null;
}

export const MAX_SCHEDULE_ATTEMPTS = 8;

async function persist(
  db: D1Database,
  spec: Schedule,
  request: MirrorSyncTaskData & { reason?: string },
) {
  const full = spec.dedupeKey === "mirror:full";
  for (let attempt = 0; attempt < MAX_SCHEDULE_ATTEMPTS; attempt++) {
    // Include historical queue slots. Both producers now insert under the same unique key.
    const current = await db
      .prepare(`SELECT id, generation, dedupe_key, status, meta_json, retry_payload_json
      FROM background_jobs WHERE dedupe_key IN ('mirror:full','mirror:deps','mirror:queue:deps')
        AND status IN ('scheduled','queued','running')
      ORDER BY dedupe_key = 'mirror:full' DESC, updated_at DESC LIMIT 1`)
      .first<Active>();
    const existing = full && current?.dedupe_key !== spec.dedupeKey ? null : current;
    if (existing?.status === "running") {
      // A publisher owns its snapshot until finalization. Free only the scheduling slot.
      await db
        .prepare(`UPDATE background_jobs SET dedupe_key = NULL
        WHERE id = ? AND generation = ? AND status = 'running' AND dedupe_key = ?`)
        .bind(existing.id, existing.generation, existing.dedupe_key)
        .run();
      continue;
    }
    // Pending full jobs always take a fresh primary snapshot after claiming publication.
    if (!full && existing?.dedupe_key === "mirror:full") return null;
    const now = Date.now();
    const runAfter = new Date(now + spec.delaySeconds * 1000).toISOString();
    const parse = (json?: string | null): MirrorSyncTaskData => {
      if (!json) return {};
      const value = safeJsonParse<MirrorSyncTaskData | null>(json, null);
      return value && typeof value === "object" && !Array.isArray(value)
        ? value
        : { scope: "full" };
    };
    const intent = mergeMirrorIntent(
      parse(existing?.meta_json),
      parse(existing?.retry_payload_json),
      request,
    );
    const data = boundedIntent({
      origin: request.origin,
      pathname: request.pathname,
      method: request.method,
      ...(request.reason ? { reason: request.reason } : {}),
      ...(intent.scope === "full" ? { trackProgress: true } : { tier: request.tier }),
      ...intent,
    });
    const json = JSON.stringify(data);
    const updated = new Date(now).toISOString();
    const stmt = existing
      ? db
          .prepare(`UPDATE background_jobs SET generation = CAST(generation AS INTEGER) + 1,
          status = 'scheduled', run_after = ?, meta_json = ?, retry_payload_json = ?, retryable = 1, updated_at = ?
          WHERE id = ? AND generation = ? AND status IN ('scheduled', 'queued') RETURNING id, generation`)
          .bind(runAfter, json, json, updated, existing.id, existing.generation)
      : db
          .prepare(`INSERT INTO background_jobs
          (id,type,plugin_id,title,permission,dedupe_key,status,run_after,meta_json,retry_payload_json,retryable,created_at,updated_at)
          VALUES (?, 'mirror:sync', 'r2-mirror', ?, 'site:manage', ?, 'scheduled', ?, ?, ?, 1, ?, ?)
          ON CONFLICT DO NOTHING RETURNING id,generation`)
          .bind(
            crypto.randomUUID(),
            spec.title,
            spec.dedupeKey,
            runAfter,
            json,
            json,
            updated,
            updated,
          );
    type Job = { id: string; generation: number };
    const result = existing
      ? await stmt.all<Job>()
      : (await db.batch<Job>([detachFailedMirrorJobs(db, spec.dedupeKey), stmt]))[1];
    const job = result?.results[0];
    if (job) return { job, data };
  }
  // Extreme contention: a separate tracked rebuild still takes the publication lock.
  const data = {
    origin: request.origin,
    scope: "full",
    tier: "full",
    d1Bookmark: "first-primary",
  } as const;
  const job = await createBackgroundJob(db, {
    ...mirrorJob,
    title: "adminSettings.mirrorTaskFull",
    meta: data,
    retryPayload: data,
  });
  if (!job) throw new Error("Could not track mirror recovery");
  return { job, data };
}

export async function scheduleMirrorJob(
  db: D1Database,
  queue: Queue<unknown>,
  spec: Schedule,
  request: MirrorSyncTaskData & { reason?: string },
) {
  const saved = await persist(db, spec, request);
  if (!saved) return true;
  const { job, data } = saved;
  try {
    await queue.send(
      {
        type: mirrorJob.type,
        data,
        _job: { id: job.id, generation: job.generation, managed: true },
      },
      { delaySeconds: spec.delaySeconds },
    );
  } catch (err) {
    await finishMirrorTaskIfLive(db, job.id, job.generation, "failed", { error: String(err) });
    throw err;
  }
  return true;
}
