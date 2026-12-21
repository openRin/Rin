import type { BatchTranslateJobStatus, BatchTranslateMode } from "@openrin/blog-core/contracts";
import { BLOG_SETTING_KEYS } from "@openrin/blog-core/contracts";
import { isMissingTableError, readSetting, SETTING_KEYS } from "@openrin/core";
import type { RinEnv } from "@openrin/server";
import { resolveWorkersAi } from "@openrin/server/bindings";
import type { StoredAiConfig } from "@openrin/server/settings-store";
import { cancelBackgroundJob, createBackgroundJob, getJobById } from "@openrin/server/task-manager";

export async function isAiConfigured(db: D1Database, env?: RinEnv): Promise<boolean> {
  if (env && resolveWorkersAi(env)) {
    return true;
  }
  const aiConfig = await readSetting<StoredAiConfig>(db, SETTING_KEYS.AI_CONFIG, {
    apiUrl: "",
    model: "",
    prompt: "",
    apiKey: "",
  });
  return Boolean(aiConfig.apiKey?.trim() && aiConfig.apiUrl?.trim());
}

export const ACTIVE_TRANSLATE_JOB_STALE_MS_QUEUE = 10 * 60 * 1000;
export const ACTIVE_TRANSLATE_JOB_STALE_MS_ASYNC = 90 * 1000;

export function isBatchTranslateJobActive(
  job: BatchTranslateJobStatus | null,
  nowMs = Date.now(),
): boolean {
  if (job?.status !== "running") return false;
  const threshold =
    job.mode === "queue"
      ? ACTIVE_TRANSLATE_JOB_STALE_MS_QUEUE
      : ACTIVE_TRANSLATE_JOB_STALE_MS_ASYNC;
  const updatedMs = Date.parse(job.updatedAt || job.startedAt || "");
  return Number.isFinite(updatedMs) && nowMs - updatedMs < threshold;
}

export async function readBatchTranslateJob(
  db: D1Database,
): Promise<BatchTranslateJobStatus | null> {
  const job = await readSetting<BatchTranslateJobStatus | null>(
    db,
    BLOG_SETTING_KEYS.AI_TRANSLATE_JOB,
    null,
  );
  if (!job || typeof job.id !== "string") return null;
  if (job.status === "running" && !isBatchTranslateJobActive(job)) {
    const stalled: BatchTranslateJobStatus = {
      ...job,
      status: "failed",
      finishedAt: job.finishedAt ?? job.updatedAt,
      lastError: job.lastError || "Task interrupted before completion",
    };
    await writeBatchTranslateJob(db, stalled).catch(() => {});
    return stalled;
  }
  return job;
}

export async function cancelBatchTranslateJob(
  db: D1Database,
  jobId?: string,
): Promise<BatchTranslateJobStatus | null> {
  const job = await readSetting<BatchTranslateJobStatus | null>(
    db,
    BLOG_SETTING_KEYS.AI_TRANSLATE_JOB,
    null,
  );
  if (!job || typeof job.id !== "string") return null;
  if (job.status === "running" && (!jobId || job.id === jobId)) {
    const nowIso = new Date().toISOString();
    const cancelled: BatchTranslateJobStatus = {
      ...job,
      status: "failed",
      updatedAt: nowIso,
      finishedAt: nowIso,
      lastError: "Cancelled by user",
    };
    await writeBatchTranslateJob(db, cancelled);
    return cancelled;
  }
  return job;
}

async function writeBatchTranslateJob(db: D1Database, job: BatchTranslateJobStatus): Promise<void> {
  await db
    .prepare(
      "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 0, ?) " +
        "ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
    )
    .bind(BLOG_SETTING_KEYS.AI_TRANSLATE_JOB, JSON.stringify(job), job.updatedAt)
    .run();
}

export async function startBatchTranslateJob(
  db: D1Database,
  id: string,
  mode: BatchTranslateMode,
  total: number,
): Promise<BatchTranslateJobStatus> {
  const nowIso = new Date().toISOString();
  const job: BatchTranslateJobStatus = {
    id,
    mode,
    status: "running",
    total,
    completed: 0,
    failed: 0,
    skipped: 0,
    startedAt: nowIso,
    updatedAt: nowIso,
    finishedAt: null,
  };
  await writeBatchTranslateJob(db, job);
  return job;
}

export async function isBatchTranslateJobRunning(db: D1Database, jobId: string): Promise<boolean> {
  const row = await db
    .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
    .bind(BLOG_SETTING_KEYS.AI_TRANSLATE_JOB)
    .first<{ value_json?: string }>();
  if (!row?.value_json) return false;
  try {
    const job = JSON.parse(row.value_json) as BatchTranslateJobStatus;
    return job.id === jobId && job.status === "running";
  } catch {
    return false;
  }
}

export function prepareRecordBatchOutcomeStatement(
  db: D1Database,
  jobId: string,
  outcome: "completed" | "skipped" | "failed",
  errorMessage?: string,
  nowIso = new Date().toISOString(),
): D1PreparedStatement {
  const addCompleted = outcome === "completed" ? 1 : 0;
  const addSkipped = outcome === "skipped" ? 1 : 0;
  const addFailed = outcome === "failed" ? 1 : 0;
  const nextCompletedExpr = `(COALESCE(CAST(json_extract(value_json, '$.completed') AS INTEGER), 0) + ${addCompleted})`;
  const nextSkippedExpr = `(COALESCE(CAST(json_extract(value_json, '$.skipped') AS INTEGER), 0) + ${addSkipped})`;
  const nextFailedExpr = `(COALESCE(CAST(json_extract(value_json, '$.failed') AS INTEGER), 0) + ${addFailed})`;
  const doneExpr = `(${nextCompletedExpr} + ${nextSkippedExpr} + ${nextFailedExpr} >= COALESCE(CAST(json_extract(value_json, '$.total') AS INTEGER), 0))`;
  const statusExpr = `CASE WHEN ${doneExpr} THEN CASE WHEN ${nextFailedExpr} > 0 AND ${nextCompletedExpr} = 0 THEN 'failed' ELSE 'completed' END ELSE json_extract(value_json, '$.status') END`;
  const finishedAtExpr = `CASE WHEN ${doneExpr} THEN ? ELSE json_extract(value_json, '$.finishedAt') END`;
  const lastErrorExpr =
    errorMessage !== undefined ? "?" : "json_extract(value_json, '$.lastError')";

  const sql =
    "UPDATE site_settings SET value_json = json_set(value_json, " +
    `'$.completed', ${nextCompletedExpr}, ` +
    `'$.skipped', ${nextSkippedExpr}, ` +
    `'$.failed', ${nextFailedExpr}, ` +
    "'$.updatedAt', ?, " +
    `'$.lastError', ${lastErrorExpr}, ` +
    `'$.status', ${statusExpr}, ` +
    `'$.finishedAt', ${finishedAtExpr}` +
    "), updated_at = ? " +
    "WHERE key = ? AND json_valid(value_json) = 1 AND json_extract(value_json, '$.id') = ? AND json_extract(value_json, '$.status') = 'running'";

  const bindings: unknown[] = [nowIso];
  if (errorMessage !== undefined) {
    bindings.push(errorMessage);
  }
  bindings.push(nowIso, nowIso, BLOG_SETTING_KEYS.AI_TRANSLATE_JOB, jobId);
  return db.prepare(sql).bind(...bindings);
}

export async function recordBatchTranslateOutcome(
  db: D1Database,
  jobId: string,
  outcome: "completed" | "skipped" | "failed",
  errorMessage?: string,
): Promise<void> {
  await prepareRecordBatchOutcomeStatement(db, jobId, outcome, errorMessage).run();
}

export async function createBatchTranslateBackgroundJob(
  db: D1Database,
  opts: {
    jobId: string;
    userId: number;
    isAny: boolean;
    total: number;
    entryCount: number;
    targetLocales: readonly string[];
  },
): Promise<{ id: string; generation: number } | null> {
  try {
    return await createBackgroundJob(db, {
      id: opts.jobId,
      type: "ai-translate-entry",
      pluginId: "entries",
      title: "adminEntries.taskAiTranslate",
      permission: "entries:manage:own",
      createdBy: opts.userId,
      dedupeKey: opts.isAny ? "entries:ai-translate" : `entries:ai-translate:${opts.userId}`,
      total: opts.total,
      status: "running",
      meta: { entryCount: opts.entryCount, targetLocales: opts.targetLocales },
      supersedeActive: true,
    });
  } catch (err) {
    if (!isMissingTableError(err)) {
      console.warn("[entries] Failed to create ai-translate background job:", err);
    }
    return null;
  }
}

export async function cancelAuthorizedTranslateBackgroundJob(
  db: D1Database,
  targetId: string,
  actor: { id: number; isAny: boolean },
): Promise<void> {
  try {
    const existing = await getJobById(db, targetId);
    if (existing?.type !== "ai-translate-entry") return;
    if (!actor.isAny && existing.createdBy !== actor.id) return;
    await cancelBackgroundJob(db, targetId);
  } catch (err) {
    if (!isMissingTableError(err)) {
      console.warn("[entries] Failed to cancel ai-translate background job:", err);
    }
  }
}
