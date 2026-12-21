import { isMissingTableError } from "@openrin/core";
import type { RinEnv } from "@openrin/server";
import { resolveTaskQueue } from "@openrin/server/bindings";
import { AppError } from "@openrin/server/errors";
import { normalizeHttpUrl } from "@openrin/server/storage";
import { createBackgroundJob, finishJob } from "@openrin/server/task-manager";
import { enqueueTask } from "@openrin/server/task-queue";
import { safeJsonParse } from "@openrin/server/utils";
import { normalizeRewriteHosts } from "./media-url-rewrite-utils.ts";

export const MEDIA_URL_REWRITE_TASK = "media:rewrite-urls";
export const JOB_SETTINGS_KEY = "media.url_rewrite_job";

export type MediaUrlRewriteStage = string;

export interface MediaUrlRewriteJobState {
  status: "idle" | "running" | "completed" | "failed";
  stage: MediaUrlRewriteStage | null;
  targetHost: string;
  updatedCount: number;
  startedAt: string | null;
  updatedAt: string | null;
  finishedAt: string | null;
  error: string | null;
}

export interface MediaUrlRewriteTaskData {
  stage?: MediaUrlRewriteStage;
  offset?: number;
  afterId?: number;
  targetHost?: string;
  oldHosts?: string[];
  siteOrigin?: string;
  updatedCount?: number;
  startedAt?: string;
}

const DEFAULT_JOB_STATE: MediaUrlRewriteJobState = {
  status: "idle",
  stage: null,
  targetHost: "",
  updatedCount: 0,
  startedAt: null,
  updatedAt: null,
  finishedAt: null,
  error: null,
};

export function parseMediaUrlRewriteJobJson(rawJson?: string | null): MediaUrlRewriteJobState {
  if (!rawJson) return { ...DEFAULT_JOB_STATE };
  const parsed = safeJsonParse<Partial<MediaUrlRewriteJobState>>(rawJson, {});
  return {
    ...DEFAULT_JOB_STATE,
    ...parsed,
    updatedCount: Number.isFinite(Number(parsed.updatedCount)) ? Number(parsed.updatedCount) : 0,
  };
}

export async function readMediaUrlRewriteJob(db: D1Database): Promise<MediaUrlRewriteJobState> {
  const row = await db
    .prepare("SELECT value_json FROM site_settings WHERE key = ?")
    .bind(JOB_SETTINGS_KEY)
    .first<{ value_json: string }>();
  return parseMediaUrlRewriteJobJson(row?.value_json);
}

export function isMediaUrlRewriteJobActive(job: MediaUrlRewriteJobState): boolean {
  if (job.status !== "running") return false;
  const ts = job.updatedAt ? Date.parse(job.updatedAt) : Number.NaN;
  if (!Number.isFinite(ts)) return false;
  return Date.now() - ts < 10 * 60_000;
}

export async function writeJobState(db: D1Database, state: MediaUrlRewriteJobState): Promise<void> {
  const nowIso = new Date().toISOString();
  await db
    .prepare(
      "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 0, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
    )
    .bind(JOB_SETTINGS_KEY, JSON.stringify(state), nowIso)
    .run();
}

export async function flushStatements(db: D1Database, stmts: D1PreparedStatement[]): Promise<void> {
  for (let i = 0; i < stmts.length; i += 50) {
    const slice = stmts.slice(i, i + 50);
    if (slice.length === 1) await slice[0]!.run();
    else await db.batch(slice);
  }
}

export async function startMediaUrlRewriteJob(
  db: D1Database,
  env: RinEnv,
  opts: {
    targetHost: string;
    oldHosts?: readonly string[];
    siteOrigin?: string;
    requireQueue?: boolean;
  },
): Promise<{ queued: boolean; job: MediaUrlRewriteJobState | null }> {
  const queue = resolveTaskQueue(env);
  if (!queue) {
    if (opts.requireQueue) {
      throw new AppError("INTERNAL_ERROR", 503, "queue.notConfigured");
    }
    return { queued: false, job: null };
  }

  const targetHost = normalizeHttpUrl(opts.targetHost);
  const oldHosts = normalizeRewriteHosts(opts.oldHosts ?? [], targetHost);
  const siteOrigin = normalizeHttpUrl(opts.siteOrigin ?? env.SITE_ORIGIN ?? "");
  const nowIso = new Date().toISOString();

  const job: MediaUrlRewriteJobState = {
    status: "running",
    stage: "assets",
    targetHost,
    updatedCount: 0,
    startedAt: nowIso,
    updatedAt: nowIso,
    finishedAt: null,
    error: null,
  };
  await writeJobState(db, job);
  let bgJob: { id: string; generation: number } | null = null;
  try {
    bgJob = await createBackgroundJob(db, {
      type: MEDIA_URL_REWRITE_TASK,
      pluginId: "media",
      title: "adminMedia.taskRewriteUrls",
      permission: "site:manage",
      dedupeKey: "media:rewrite-urls",
      total: 1,
      status: "running",
      phase: "assets",
      meta: { targetHost },
      supersedeActive: true,
    });
  } catch (err) {
    if (!isMissingTableError(err)) {
      console.warn("[media-url-rewrite] Failed to create background job:", err);
    }
  }

  try {
    await enqueueTask(env, {
      type: MEDIA_URL_REWRITE_TASK,
      data: {
        stage: "assets",
        offset: 0,
        targetHost,
        oldHosts,
        siteOrigin,
        updatedCount: 0,
        startedAt: nowIso,
      } satisfies MediaUrlRewriteTaskData,
      ...(bgJob ? { _job: { id: bgJob.id, generation: bgJob.generation, managed: true } } : {}),
    });
  } catch (err) {
    if (bgJob) {
      await finishJob(db, bgJob.id, "failed", {
        error: err instanceof Error ? err.message : String(err),
      });
    }
    throw err;
  }

  return { queued: true, job };
}
