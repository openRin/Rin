import { prepareSyncEntryFtsStatements } from "@openrin/blog-core";
import type { I18nSettings, SupportedLocale } from "@openrin/contracts";
import { DEFAULT_I18N_SETTINGS, prepareCacheEpochBumpStatement, SETTING_KEYS } from "@openrin/core";
import type { TableRow } from "@openrin/db";
import { prepInsert, prepUpdate } from "@openrin/db";
import { renderMarkdownEdgeFallback } from "@openrin/markdown/edge";
import type { RinEnv } from "@openrin/server";
import { DEFAULT_AI_CONFIG, type StoredAiConfig } from "@openrin/server/settings-store";
import { safeJsonParse } from "@openrin/server/utils";
import {
  prepareRecordBatchOutcomeStatement,
  recordBatchTranslateOutcome,
} from "./translate-job.ts";
import { translateWithAi } from "./translate-text.ts";

export {
  ACTIVE_TRANSLATE_JOB_STALE_MS_ASYNC,
  ACTIVE_TRANSLATE_JOB_STALE_MS_QUEUE,
  cancelBatchTranslateJob,
  isAiConfigured,
  isBatchTranslateJobActive,
  prepareRecordBatchOutcomeStatement,
  readBatchTranslateJob,
  recordBatchTranslateOutcome,
  startBatchTranslateJob,
} from "./translate-job.ts";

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
  const compiled = await renderMarkdownEdgeFallback(nextContentMd, { allowStyleBlocks: true });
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
