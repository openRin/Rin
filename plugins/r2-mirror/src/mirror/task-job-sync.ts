import { isMissingTableError } from "@openrin/core";
import { getJobById } from "@openrin/server/task-manager";

export async function isMirrorTaskSuperseded(
  db: D1Database | undefined,
  taskJobId: string | undefined,
  taskGeneration: number | undefined,
): Promise<boolean> {
  if (!db || !taskJobId) return false;
  const existing = await getJobById(db, taskJobId);
  if (!existing) return false;
  if (existing.status === "cancelled") return true;
  if (taskGeneration !== undefined && existing.generation > taskGeneration) return true;
  return false;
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
      "meta_json = json_patch(CASE WHEN json_valid(meta_json) THEN meta_json ELSE '{}' END, ?)",
    );
    bindings.push(JSON.stringify(options.metaPatch));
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
