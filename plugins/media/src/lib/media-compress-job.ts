import { BLOG_SETTING_KEYS } from "@openrin/blog-core/contracts";
import type {
  BatchMediaCompressJobStatus,
  BatchMediaCompressMode,
  MediaVariantDTO,
  MediaVariantPreset,
} from "@openrin/contracts";
import { readSetting } from "@openrin/core";
import type { TableRow } from "@openrin/db";

export interface IncomingMediaVariant {
  preset: MediaVariantPreset;
  width: number;
  height: number;
  bytes: Uint8Array;
  mimeType?: string;
}

export function toMediaVariantDto(row: TableRow<"media_variants">): MediaVariantDTO {
  return {
    id: row.id,
    assetId: row.asset_id,
    preset: row.preset as MediaVariantPreset,
    width: row.width,
    height: row.height,
    key: row.key,
    url: row.url,
    mimeType: row.mime_type,
    sizeBytes: row.size_bytes,
    createdAt: row.created_at,
  };
}

export const ACTIVE_COMPRESS_JOB_STALE_MS = 10 * 60 * 1000;
export const ACTIVE_COMPRESS_JOB_STALE_MS_ASYNC = 90 * 1000;

export function isBatchMediaCompressJobActive(
  job: BatchMediaCompressJobStatus | null,
  nowMs = Date.now(),
): boolean {
  if (job?.status !== "running") return false;
  const threshold =
    job.mode === "queue" ? ACTIVE_COMPRESS_JOB_STALE_MS : ACTIVE_COMPRESS_JOB_STALE_MS_ASYNC;
  const updatedMs = Date.parse(job.updatedAt || job.startedAt || "");
  return Number.isFinite(updatedMs) && nowMs - updatedMs < threshold;
}

function upsertCompressJob(db: D1Database, job: BatchMediaCompressJobStatus, updatedAt: string) {
  return db
    .prepare(
      "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 0, ?) " +
        "ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
    )
    .bind(BLOG_SETTING_KEYS.MEDIA_COMPRESS_JOB, JSON.stringify(job), updatedAt)
    .run();
}

export async function readBatchMediaCompressJob(
  db: D1Database,
): Promise<BatchMediaCompressJobStatus | null> {
  const job = await readSetting<BatchMediaCompressJobStatus | null>(
    db,
    BLOG_SETTING_KEYS.MEDIA_COMPRESS_JOB,
    null,
  );
  if (!job || typeof job.id !== "string") return null;
  if (job.status === "running" && !isBatchMediaCompressJobActive(job)) {
    const stalled: BatchMediaCompressJobStatus = {
      ...job,
      status: "failed",
      finishedAt: job.finishedAt ?? job.updatedAt,
      lastError: job.lastError || "Task interrupted before completion",
    };
    await upsertCompressJob(db, stalled, stalled.updatedAt).catch(() => {});
    return stalled;
  }
  return job;
}

export async function startBatchMediaCompressJob(
  db: D1Database,
  id: string,
  mode: BatchMediaCompressMode,
  total: number,
): Promise<BatchMediaCompressJobStatus> {
  const nowIso = new Date().toISOString();
  const job: BatchMediaCompressJobStatus = {
    id,
    mode,
    status: "running",
    total,
    completed: 0,
    skipped: 0,
    failed: 0,
    generatedVariants: 0,
    savedBytes: 0,
    startedAt: nowIso,
    updatedAt: nowIso,
    finishedAt: null,
  };
  await upsertCompressJob(db, job, nowIso);
  return job;
}

export function prepareRecordCompressOutcomeStatement(
  db: D1Database,
  jobId: string,
  outcome: "completed" | "skipped" | "failed",
  stats?: { generatedVariants?: number; savedBytes?: number; errorMessage?: string },
): D1PreparedStatement {
  const nowIso = new Date().toISOString();
  const cInc = outcome === "completed" ? 1 : 0;
  const sInc = outcome === "skipped" ? 1 : 0;
  const fInc = outcome === "failed" ? 1 : 0;
  const vInc = Math.max(0, Math.round(stats?.generatedVariants ?? 0));
  const bInc = Math.max(0, Math.round(stats?.savedBytes ?? 0));

  return db
    .prepare(
      "UPDATE site_settings SET value_json = json_set(value_json, " +
        "'$.completed', json_extract(value_json, '$.completed') + ?, " +
        "'$.skipped', json_extract(value_json, '$.skipped') + ?, " +
        "'$.failed', json_extract(value_json, '$.failed') + ?, " +
        "'$.generatedVariants', json_extract(value_json, '$.generatedVariants') + ?, " +
        "'$.savedBytes', json_extract(value_json, '$.savedBytes') + ?, " +
        "'$.updatedAt', ?, " +
        "'$.status', CASE WHEN (json_extract(value_json, '$.completed') + ? + json_extract(value_json, '$.skipped') + ? + json_extract(value_json, '$.failed') + ?) >= json_extract(value_json, '$.total') " +
        "THEN CASE WHEN (json_extract(value_json, '$.failed') + ?) > 0 AND (json_extract(value_json, '$.completed') + ?) = 0 THEN 'failed' ELSE 'completed' END " +
        "ELSE json_extract(value_json, '$.status') END, " +
        "'$.finishedAt', CASE WHEN (json_extract(value_json, '$.completed') + ? + json_extract(value_json, '$.skipped') + ? + json_extract(value_json, '$.failed') + ?) >= json_extract(value_json, '$.total') " +
        "THEN ? ELSE json_extract(value_json, '$.finishedAt') END" +
        (stats?.errorMessage ? ", '$.lastError', ?" : "") +
        "), updated_at = ? WHERE key = ? AND json_extract(value_json, '$.id') = ?",
    )
    .bind(
      cInc,
      sInc,
      fInc,
      vInc,
      bInc,
      nowIso,
      cInc,
      sInc,
      fInc,
      fInc,
      cInc,
      cInc,
      sInc,
      fInc,
      nowIso,
      ...(stats?.errorMessage ? [stats.errorMessage] : []),
      nowIso,
      BLOG_SETTING_KEYS.MEDIA_COMPRESS_JOB,
      jobId,
    );
}

export async function recordCompressOutcome(
  db: D1Database,
  jobId: string,
  outcome: "completed" | "skipped" | "failed",
  stats?: { generatedVariants?: number; savedBytes?: number; errorMessage?: string },
): Promise<void> {
  await prepareRecordCompressOutcomeStatement(db, jobId, outcome, stats).run();
}
