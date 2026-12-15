import type {
  BatchTranslateJobStatus,
  BatchTranslateMode,
  I18nSettings,
  SupportedLocale,
} from "@openrin/contracts";
import { bumpCacheEpoch, DEFAULT_I18N_SETTINGS, readSetting, SETTING_KEYS } from "@openrin/core";
import { findMany, findOne, insertRow, updateRow } from "@openrin/db";
import { renderMarkdownEdgeFallback } from "@openrin/markdown/edge";
import { translateWithAi } from "./ai-translate.ts";
import { resolveWorkersAi } from "./cf-bindings.ts";
import type { RinEnv } from "./env.ts";
import { syncEntryFts } from "./fts.ts";
import type { StoredAiConfig } from "./routes/admin-settings.ts";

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

export async function readBatchTranslateJob(
  db: D1Database,
): Promise<BatchTranslateJobStatus | null> {
  const job = await readSetting<BatchTranslateJobStatus | null>(
    db,
    SETTING_KEYS.AI_TRANSLATE_JOB,
    null,
  );
  return job && typeof job.id === "string" ? job : null;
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

export async function recordBatchTranslateOutcome(
  db: D1Database,
  jobId: string,
  outcome: "completed" | "skipped" | "failed",
  errorMessage?: string,
): Promise<void> {
  const current = await readBatchTranslateJob(db);
  if (!current || current.id !== jobId) return;

  const nowIso = new Date().toISOString();
  const next: BatchTranslateJobStatus = {
    ...current,
    completed: current.completed + (outcome === "completed" ? 1 : 0),
    skipped: current.skipped + (outcome === "skipped" ? 1 : 0),
    failed: current.failed + (outcome === "failed" ? 1 : 0),
    updatedAt: nowIso,
    lastError: errorMessage ?? current.lastError,
  };

  const processed = next.completed + next.skipped + next.failed;
  if (processed >= next.total) {
    next.status = next.failed > 0 && next.completed === 0 ? "failed" : "completed";
    next.finishedAt = nowIso;
  }

  await writeBatchTranslateJob(db, next);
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
  const finish = async (
    outcome: "completed" | "skipped" | "failed",
    result: { ok: boolean; skipped?: boolean; reason?: string },
  ) => {
    if (options?.jobId && !(outcome === "failed" && options.skipFailureRecord)) {
      await recordBatchTranslateOutcome(db, options.jobId, outcome, result.reason);
    }
    return result;
  };

  const entry = await findOne(db, "entries", { id: entryId });
  if (!entry) {
    return finish("skipped", { ok: false, skipped: true });
  }

  const translations = await findMany(db, "entry_translations", {
    where: { entry_id: entryId },
    orderBy: "sort_order ASC, id ASC",
  });
  if (translations.length === 0) {
    return finish("skipped", { ok: false, skipped: true });
  }

  const existingTarget = translations.find((tr) => tr.locale === targetLocale);
  if (existingTarget && !options?.overwrite) {
    return finish("skipped", { ok: true, skipped: true });
  }

  const i18n = await readSetting<I18nSettings>(db, SETTING_KEYS.I18N_CONFIG, DEFAULT_I18N_SETTINGS);
  const source =
    (options?.sourceLocale && translations.find((tr) => tr.locale === options.sourceLocale)) ||
    translations.find((tr) => tr.locale === i18n.defaultLocale) ||
    translations[0]!;

  if (source.locale === targetLocale) {
    return finish("skipped", { ok: true, skipped: true });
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
  );

  if (!translated.ok) {
    return finish("failed", { ok: false, reason: translated.reason });
  }

  const nextTitle = translated.title?.trim() || source.title;
  const nextSummary = translated.summary ?? "";
  const nextAiSummary = translated.aiSummary?.trim() || null;
  const nextContentMd = translated.contentMd?.trim() ? translated.contentMd : source.content_md;
  const compiled = renderMarkdownEdgeFallback(nextContentMd);
  const nowIso = new Date().toISOString();

  if (existingTarget) {
    await updateRow(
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
    );
  } else {
    const maxSort = translations.reduce((max, tr) => Math.max(max, tr.sort_order), -1);
    await insertRow(db, "entry_translations", {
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
    });
  }

  const refreshed = await findMany(db, "entry_translations", {
    where: { entry_id: entryId },
    orderBy: "sort_order ASC, id ASC",
  });
  await syncEntryFts(
    db,
    entryId,
    entry.status,
    refreshed.map((tr) => ({
      locale: tr.locale,
      title: tr.title,
      summary: tr.summary,
      plainText: tr.plain_text,
    })),
  );
  await bumpCacheEpoch(db);

  return finish("completed", { ok: true, skipped: false });
}
