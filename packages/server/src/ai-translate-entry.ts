import type {
  BatchTranslateJobStatus,
  BatchTranslateMode,
  I18nSettings,
  SupportedLocale,
} from "@openrin/contracts";
import {
  DEFAULT_I18N_SETTINGS,
  prepareCacheEpochBumpStatement,
  readSetting,
  SETTING_KEYS,
} from "@openrin/core";
import type { TableRow } from "@openrin/db";
import { prepInsert, prepUpdate } from "@openrin/db";
import { renderMarkdownEdgeFallback } from "@openrin/markdown/edge";
import { translateWithAi } from "./ai-translate.ts";
import { resolveWorkersAi } from "./cf-bindings.ts";
import type { RinEnv } from "./env.ts";
import { prepareSyncEntryFtsStatements } from "./fts.ts";
import { DEFAULT_AI_CONFIG, type StoredAiConfig } from "./settings-store.ts";
import { safeJsonParse } from "./utils.ts";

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
    SETTING_KEYS.AI_TRANSLATE_JOB,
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
    SETTING_KEYS.AI_TRANSLATE_JOB,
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
    .bind(SETTING_KEYS.AI_TRANSLATE_JOB, JSON.stringify(job), job.updatedAt)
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
    "WHERE key = ? AND json_valid(value_json) = 1 AND json_extract(value_json, '$.id') = ?";

  const bindings: unknown[] = [nowIso];
  if (errorMessage !== undefined) {
    bindings.push(errorMessage);
  }
  bindings.push(nowIso, nowIso, SETTING_KEYS.AI_TRANSLATE_JOB, jobId);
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

export interface TranslateEntryOptions {
  sourceLocale?: SupportedLocale;
  overwrite?: boolean;
  uiLocale?: SupportedLocale;
  env?: RinEnv;
  jobId?: string;
  skipFailureRecord?: boolean;
}

export async function translateEntryToLocale(
  db: D1Database,
  entryId: number,
  targetLocale: SupportedLocale,
  options?: TranslateEntryOptions,
): Promise<{ ok: boolean; skipped?: boolean; reason?: string }> {
  const finishEarly = async (
    outcome: "skipped" | "failed",
    result: { ok: boolean; skipped?: boolean; reason?: string },
  ) => {
    if (options?.jobId && !(outcome === "failed" && options.skipFailureRecord)) {
      await recordBatchTranslateOutcome(db, options.jobId, outcome, result.reason);
    }
    return result;
  };

  const [entryRes, trRes, settingsRes] = await db.batch([
    db.prepare("SELECT * FROM entries WHERE id = ? LIMIT 1").bind(entryId),
    db
      .prepare(
        "SELECT * FROM entry_translations WHERE entry_id = ? ORDER BY sort_order ASC, id ASC",
      )
      .bind(entryId),
    db
      .prepare("SELECT key, value_json FROM site_settings WHERE key IN (?, ?)")
      .bind(SETTING_KEYS.I18N_CONFIG, SETTING_KEYS.AI_CONFIG),
  ]);

  const entry = (entryRes?.results?.[0] ?? null) as TableRow<"entries"> | null;
  if (!entry) {
    return finishEarly("skipped", { ok: false, skipped: true });
  }

  const translations = (trRes?.results ?? []) as TableRow<"entry_translations">[];
  if (translations.length === 0) {
    return finishEarly("skipped", { ok: false, skipped: true });
  }

  const existingTarget = translations.find((tr) => tr.locale === targetLocale);
  if (existingTarget && !options?.overwrite) {
    return finishEarly("skipped", { ok: true, skipped: true });
  }

  const settingsRows = (settingsRes?.results ?? []) as Array<{ key: string; value_json: string }>;
  const settingsMap = new Map(settingsRows.map((r) => [r.key, r.value_json]));
  const i18n = safeJsonParse<I18nSettings>(
    settingsMap.get(SETTING_KEYS.I18N_CONFIG),
    DEFAULT_I18N_SETTINGS,
  );
  const aiConfig = safeJsonParse<StoredAiConfig>(
    settingsMap.get(SETTING_KEYS.AI_CONFIG),
    DEFAULT_AI_CONFIG,
  );

  const source =
    (options?.sourceLocale && translations.find((tr) => tr.locale === options.sourceLocale)) ||
    translations.find((tr) => tr.locale === i18n.defaultLocale) ||
    translations[0]!;

  if (source.locale === targetLocale) {
    return finishEarly("skipped", { ok: true, skipped: true });
  }

  const translated = await translateWithAi(
    db,
    {
      kind: "entry",
      sourceLocale: source.locale as SupportedLocale,
      targetLocale,
      title: source.title,
      summary: source.summary,
      aiSummary: source.ai_summary ?? "",
      contentMd: source.content_md,
    },
    options?.uiLocale ?? "en",
    options?.env,
    aiConfig,
  );

  if (!translated.ok) {
    return finishEarly("failed", { ok: false, reason: translated.reason });
  }

  const nextTitle = translated.title?.trim() || source.title;
  const nextSummary = translated.summary ?? "";
  const nextAiSummary = translated.aiSummary?.trim() || null;
  const nextContentMd = translated.contentMd?.trim() ? translated.contentMd : source.content_md;
  const compiled = await renderMarkdownEdgeFallback(nextContentMd);
  const nowIso = new Date().toISOString();

  const writeStmts: D1PreparedStatement[] = [];
  let updatedTranslations: Array<{
    locale: string;
    title: string;
    summary: string;
    plainText: string;
  }>;

  if (existingTarget) {
    writeStmts.push(
      prepUpdate(
        db,
        "entry_translations",
        {
          title: nextTitle,
          summary: nextSummary,
          ai_summary: nextAiSummary ?? existingTarget.ai_summary,
          content_md: nextContentMd,
          rendered_html: compiled.renderedHtml,
          toc_json: JSON.stringify(compiled.toc),
          features_json: JSON.stringify(compiled.features),
          render_version: compiled.renderVersion,
          render_mode: compiled.renderMode,
          plain_text: compiled.plainText,
          updated_at: nowIso,
        },
        { id: existingTarget.id },
      ),
    );
    updatedTranslations = translations.map((tr) =>
      tr.id === existingTarget.id
        ? {
            locale: tr.locale,
            title: nextTitle,
            summary: nextSummary,
            plainText: compiled.plainText,
          }
        : {
            locale: tr.locale,
            title: tr.title,
            summary: tr.summary,
            plainText: tr.plain_text,
          },
    );
  } else {
    const maxSort = translations.reduce((max, tr) => Math.max(max, tr.sort_order), -1);
    writeStmts.push(
      prepInsert(db, "entry_translations", {
        entry_id: entryId,
        locale: targetLocale,
        title: nextTitle,
        summary: nextSummary,
        ai_summary: nextAiSummary,
        content_md: nextContentMd,
        rendered_html: compiled.renderedHtml,
        toc_json: JSON.stringify(compiled.toc),
        features_json: JSON.stringify(compiled.features),
        render_version: compiled.renderVersion,
        render_mode: compiled.renderMode,
        plain_text: compiled.plainText,
        sort_order: maxSort + 1,
        updated_at: nowIso,
      }),
    );
    updatedTranslations = [
      ...translations.map((tr) => ({
        locale: tr.locale,
        title: tr.title,
        summary: tr.summary,
        plainText: tr.plain_text,
      })),
      {
        locale: targetLocale,
        title: nextTitle,
        summary: nextSummary,
        plainText: compiled.plainText,
      },
    ];
  }

  writeStmts.push(
    ...prepareSyncEntryFtsStatements(db, entryId, entry.status, updatedTranslations),
    prepareCacheEpochBumpStatement(db, nowIso),
  );
  if (options?.jobId) {
    writeStmts.push(
      prepareRecordBatchOutcomeStatement(db, options.jobId, "completed", undefined, nowIso),
    );
  }

  await db.batch(writeStmts);
  return { ok: true, skipped: false };
}
