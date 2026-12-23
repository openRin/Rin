import { isMissingTableError } from "@openrin/core";
import { getJobById } from "@openrin/server/task-manager";

export async function isMirrorTaskSuperseded(
  db: D1Database | undefined,
  taskJobId: string | undefined,
  taskGeneration: number | undefined,
): Promise<boolean> {
  if (!db || !taskJobId) return false;
  const existing = await getJobById(db, taskJobId);
  if (!existing) return taskGeneration !== undefined;
  if (["cancelled", "completed", "failed"].includes(existing.status)) return true;
  return taskGeneration !== undefined && existing.generation !== taskGeneration;
}

export async function setMirrorChunkProgressIdempotent(
  db: D1Database | undefined,
  taskJobId: string | undefined,
  taskGeneration: number | undefined,
  doneChunks: number,
  totalChunks: number,
): Promise<void> {
  if (!db || !taskJobId || totalChunks <= 1) return;
  const capped = Math.max(0, Math.min(totalChunks - 1, Math.trunc(doneChunks)));
  const nowIso = new Date().toISOString();
  try {
    const genClause = taskGeneration !== undefined ? " AND generation = ?" : "";
    const bindings: unknown[] = [capped, capped, nowIso, taskJobId];
    if (taskGeneration !== undefined) bindings.push(taskGeneration);
    await db
      .prepare(
        "UPDATE background_jobs SET completed = CASE WHEN CAST(completed AS INTEGER) < ? THEN ? ELSE CAST(completed AS INTEGER) END, " +
          `updated_at = ? WHERE id = ?${genClause} AND status IN ('scheduled', 'queued', 'running')`,
      )
      .bind(...bindings)
      .run();
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
  }
}

export async function finishMirrorTaskIfLive(
  db: D1Database | undefined,
  taskJobId: string | undefined,
  taskGeneration: number | undefined,
  status: "completed" | "failed",
  options?: { error?: string; metaPatch?: Record<string, unknown> },
): Promise<void> {
  if (!db || !taskJobId) return;
  if (await isMirrorTaskSuperseded(db, taskJobId, taskGeneration)) {
    return;
  }
  const nowIso = new Date().toISOString();
  const sets = ["status = ?", "run_after = NULL", "finished_at = ?", "updated_at = ?"];
  const bindings: unknown[] = [status, nowIso, nowIso];
  if (status === "completed") {
    sets.push(
      "completed = CASE WHEN CAST(completed AS INTEGER) < CAST(total AS INTEGER) THEN CAST(total AS INTEGER) ELSE CAST(completed AS INTEGER) END",
    );
  }
  if (options?.error) {
    sets.push("last_error = ?");
    bindings.push(options.error.slice(0, 500));
  }
  if (options?.metaPatch) {
    sets.push(
      `meta_json = CASE WHEN length(CAST(meta_json AS BLOB)) + length(CAST(? AS BLOB)) <= 16384
        THEN json_patch(CASE WHEN json_valid(meta_json) THEN meta_json ELSE '{}' END, ?) ELSE meta_json END`,
    );
    const patch = JSON.stringify(options.metaPatch);
    bindings.push(patch, patch);
  }
  const genClause = taskGeneration !== undefined ? " AND generation = ?" : "";
  bindings.push(taskJobId);
  if (taskGeneration !== undefined) bindings.push(taskGeneration);
  try {
    await db
      .prepare(
        `UPDATE background_jobs SET ${sets.join(", ")} WHERE id = ?${genClause} AND status IN ('scheduled', 'queued', 'running')`,
      )
      .bind(...bindings)
      .run();
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
  }
}

export async function hasRecentFailedMirrorFullJob(
  db: D1Database | undefined,
  withinMs = 15 * 60_000,
): Promise<boolean> {
  if (!db) return false;
  const cutoffIso = new Date(Date.now() - withinMs).toISOString();
  try {
    const row = await db
      .prepare(
        "SELECT 1 AS hit FROM background_jobs WHERE dedupe_key = 'mirror:full' AND status = 'failed' AND updated_at >= ? LIMIT 1",
      )
      .bind(cutoffIso)
      .first<{ hit?: number }>();
    return Boolean(row?.hit);
  } catch (err) {
    if (isMissingTableError(err)) return false;
    throw err;
  }
}

// Serialize tracked publishers across API, background, and full dedupe keys. Claim
// before reading the manifest so a successor sees the preceding dependency index.
export async function claimMirrorPublisher(db: D1Database, id: string, generation: number) {
  const now = new Date().toISOString();
  const result = await db
    .prepare(`UPDATE background_jobs
    SET phase = 'mirror:publishing', status = 'running', run_after = NULL,
        started_at = COALESCE(started_at, ?), updated_at = ?
    WHERE id = ? AND generation = ? AND status IN ('scheduled','queued','running')
      AND NOT EXISTS (SELECT 1 FROM background_jobs WHERE status = 'running'
                      AND type = 'mirror:sync' AND phase = 'mirror:publishing')`)
    .bind(now, now, id, generation)
    .run();
  return Boolean(result.meta.changes);
}

export async function releaseMirrorPublisher(db: D1Database, id: string, generation: number) {
  await db
    .prepare(`UPDATE background_jobs SET phase = '', status = 'queued'
    WHERE id = ? AND generation = ? AND status = 'running' AND phase = 'mirror:publishing'`)
    .bind(id, generation)
    .run();
}
