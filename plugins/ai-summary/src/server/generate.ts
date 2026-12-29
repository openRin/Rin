import { LOCALE_LABELS, type SupportedLocale } from "@openrin/contracts";
import {
  parseCacheEpochFromBatchResult,
  prepareCacheEpochBumpStatement,
  SETTING_KEYS,
} from "@openrin/core";
import { translateServerError } from "@openrin/i18n/errors";
import type { RinEnv } from "@openrin/server";
import { runAiChatCompletion } from "@openrin/server/ai-provider";
import type { StoredAiConfig } from "@openrin/server/settings-store";
import { safeJsonParse } from "@openrin/server/utils";

export interface AiSummaryResult {
  ok: boolean;
  aiSummary?: string;
  reason?: string;
  skipped?: boolean;
  published?: boolean;
  listed?: boolean;
}

interface EntryTranslationRow {
  id: number;
  locale: string;
  title: string;
  plain_text?: string;
  content_md?: string;
  entry_status?: string;
  entry_listed?: number;
}

export async function generateAiSummaryForEntry(
  db: D1Database,
  entryId: number,
  locale?: string,
  override?: { title?: string; contentMd?: string },
  uiLocale: SupportedLocale = "en",
  env?: RinEnv,
): Promise<AiSummaryResult> {
  const defaultAiConfig: StoredAiConfig = {
    apiUrl: "https://api.openai.com/v1",
    model: "gpt-4o-mini",
    prompt: "Summarize the following article concisely.",
    apiKey: "",
  };

  const hasOverrideContent = Boolean(override?.contentMd?.trim());
  const cols = hasOverrideContent
    ? "t.id, t.locale, t.title, e.status AS entry_status, e.listed AS entry_listed"
    : "t.id, t.locale, t.title, t.plain_text, t.content_md, e.status AS entry_status, e.listed AS entry_listed";
  const trStmt = locale
    ? db
        .prepare(
          `SELECT ${cols} FROM entry_translations t INNER JOIN entries e ON e.id = t.entry_id WHERE t.entry_id = ? AND t.locale = ? LIMIT 1`,
        )
        .bind(entryId, locale)
    : db
        .prepare(
          `SELECT ${cols} FROM entry_translations t INNER JOIN entries e ON e.id = t.entry_id WHERE t.entry_id = ? ORDER BY t.sort_order ASC, t.id ASC LIMIT 1`,
        )
        .bind(entryId);

  const [aiRowRes, trRes] = await db.batch([
    db
      .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
      .bind(SETTING_KEYS.AI_CONFIG),
    trStmt,
  ]);
  const aiRow = aiRowRes?.results?.[0] as { value_json?: string } | undefined;
  const aiConfig = aiRow?.value_json
    ? safeJsonParse<StoredAiConfig>(aiRow.value_json, defaultAiConfig)
    : defaultAiConfig;
  const tr = (trRes?.results?.[0] ?? null) as EntryTranslationRow | null;

  if (!tr) {
    return {
      ok: false,
      skipped: true,
      reason: translateServerError(uiLocale, "ai.translationNotFound"),
    };
  }

  const resolvedTitle = override?.title?.trim() || tr.title;
  const sourceText = (
    override?.contentMd?.trim() ||
    tr.plain_text ||
    tr.content_md ||
    resolvedTitle
  )
    .trim()
    .slice(0, 8000);
  if (!sourceText) {
    return {
      ok: false,
      skipped: true,
      reason: translateServerError(uiLocale, "ai.entryContentEmpty"),
    };
  }

  const localeName = LOCALE_LABELS[tr.locale as SupportedLocale] ?? tr.locale;
  const basePrompt = aiConfig.prompt?.trim() || "Summarize the following article concisely.";
  const systemPrompt =
    `${basePrompt}\n` +
    `You MUST write the summary strictly in ${localeName} (${tr.locale}). ` +
    "Limit the summary to 2-3 concise sentences (under 150 words / 200 Chinese characters). " +
    "Return only a concise plain-text summary without prefix labels or Markdown headings.";

  const completion = await runAiChatCompletion(db, env, {
    messages: [
      {
        role: "system",
        content: systemPrompt,
      },
      {
        role: "user",
        content: `${resolvedTitle}\n\n${sourceText}`,
      },
    ],
    temperature: 0.3,
    maxTokens: 300,
    timeoutMs: 20000,
    uiLocale,
    preloadedAiConfig: aiConfig,
  });

  if (!completion.ok) {
    return { ok: false, reason: completion.reason };
  }

  const summaryText = completion.text;
  const nowIso = new Date().toISOString();

  const isPublished = tr.entry_status === "published";
  const isListed = isPublished && Boolean(tr.entry_listed);
  const updateStmts: D1PreparedStatement[] = [
    db
      .prepare(
        "UPDATE entry_translations SET ai_summary = ?, updated_at = ? WHERE entry_id = ? AND id = ?",
      )
      .bind(summaryText, nowIso, entryId, tr.id),
  ];
  if (isPublished) {
    updateStmts.push(prepareCacheEpochBumpStatement(db, nowIso));
  }
  const batchResults = await db.batch(updateStmts);
  if (isPublished) {
    parseCacheEpochFromBatchResult(batchResults[1] as D1Result<{ value_json?: string }>);
  }
  return { ok: true, aiSummary: summaryText, published: isPublished, listed: isListed };
}
