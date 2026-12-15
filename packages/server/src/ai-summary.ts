import { LOCALE_LABELS, type SupportedLocale } from "@openrin/contracts";
import { bumpCacheEpoch, readSetting, SETTING_KEYS } from "@openrin/core";
import { translateServerError } from "@openrin/i18n/errors";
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
  _env?: RinEnv,
): Promise<AiSummaryResult> {
  const aiConfig = await readSetting<StoredAiConfig>(db, SETTING_KEYS.AI_CONFIG, {
    apiUrl: "https://api.openai.com/v1",
    model: "gpt-4o-mini",
    prompt: "Summarize the following article concisely.",
    apiKey: "",
  });

  if (!aiConfig.apiKey || !aiConfig.apiUrl) {
    return { ok: false, reason: translateServerError(uiLocale, "ai.notConfigured") };
  }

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

  const endpoint = `${aiConfig.apiUrl.replace(/\/+$/, "")}/chat/completions`;
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${aiConfig.apiKey}`,
      },
      body: JSON.stringify({
        model: aiConfig.model || "gpt-4o-mini",
        temperature: 0.3,
        max_tokens: 300,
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
      }),
      signal: AbortSignal.timeout(20000),
    });

    if (!response.ok) {
      return {
        ok: false,
        reason: translateServerError(uiLocale, "ai.providerHttpError", { status: response.status }),
      };
    }

    const json = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const summaryText = json.choices?.[0]?.message?.content?.trim();
    if (!summaryText) {
      return { ok: false, reason: translateServerError(uiLocale, "ai.emptySummary") };
    }

    await db
      .prepare("UPDATE entry_translations SET ai_summary = ?, updated_at = ? WHERE id = ?")
      .bind(summaryText, new Date().toISOString(), tr.id)
      .run();

    await bumpCacheEpoch(db);
    return { ok: true, aiSummary: summaryText };
  } catch (err) {
    return {
      ok: false,
      reason:
        err instanceof Error ? err.message : translateServerError(uiLocale, "ai.summaryFailed"),
    };
  }
}
