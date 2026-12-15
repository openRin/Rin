import { LOCALE_LABELS, type SupportedLocale } from "@openrin/contracts";
import { bumpCacheEpoch, readSetting, SETTING_KEYS } from "@openrin/core";
import { translateServerError } from "@openrin/i18n/errors";
import { runAiChatCompletion } from "./ai-provider.ts";
import type { RinEnv } from "./env.ts";
import type { StoredAiConfig } from "./routes/admin-settings.ts";

export interface AiSummaryResult {
  ok: boolean;
  aiSummary?: string;
  reason?: string;
}

interface EntryTranslationRow {
  id: number;
  locale: string;
  title: string;
  plain_text: string;
  content_md: string;
}

export async function generateAiSummaryForEntry(
  db: D1Database,
  entryId: number,
  locale?: string,
  override?: { title?: string; contentMd?: string },
  uiLocale: SupportedLocale = "en",
  env?: RinEnv,
): Promise<AiSummaryResult> {
  const aiConfig = await readSetting<StoredAiConfig>(db, SETTING_KEYS.AI_CONFIG, {
    apiUrl: "https://api.openai.com/v1",
    model: "gpt-4o-mini",
    prompt: "Summarize the following article concisely.",
    apiKey: "",
  });

  const tr = locale
    ? await db
        .prepare(
          "SELECT id, locale, title, plain_text, content_md FROM entry_translations WHERE entry_id = ? AND locale = ? LIMIT 1",
        )
        .bind(entryId, locale)
        .first<EntryTranslationRow>()
    : await db
        .prepare(
          "SELECT id, locale, title, plain_text, content_md FROM entry_translations WHERE entry_id = ? ORDER BY sort_order ASC, id ASC LIMIT 1",
        )
        .bind(entryId)
        .first<EntryTranslationRow>();

  if (!tr) {
    return { ok: false, reason: translateServerError(uiLocale, "ai.translationNotFound") };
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
    return { ok: false, reason: translateServerError(uiLocale, "ai.entryContentEmpty") };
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
  });

  if (!completion.ok) {
    return { ok: false, reason: completion.reason };
  }

  const summaryText = completion.text;

  await db
    .prepare("UPDATE entry_translations SET ai_summary = ?, updated_at = ? WHERE id = ?")
    .bind(summaryText, new Date().toISOString(), tr.id)
    .run();

  await bumpCacheEpoch(db);
  return { ok: true, aiSummary: summaryText };
}
