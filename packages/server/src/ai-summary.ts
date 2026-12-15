import { bumpCacheEpoch, readSetting, SETTING_KEYS } from "@rin/core";
import { entryTranslations, type RinDatabase } from "@rin/db";
import { and, eq } from "drizzle-orm";
import type { StoredAiConfig } from "./routes/admin-settings.ts";

export interface AiSummaryResult {
  ok: boolean;
  aiSummary?: string;
  reason?: string;
}

export async function generateAiSummaryForEntry(
  db: RinDatabase,
  entryId: number,
  locale?: string,
): Promise<AiSummaryResult> {
  const aiConfig = await readSetting<StoredAiConfig>(db, SETTING_KEYS.AI_CONFIG, {
    apiUrl: "https://api.openai.com/v1",
    model: "gpt-4o-mini",
    prompt: "Summarize the following article concisely in the same language.",
    apiKey: "",
  });

  if (!aiConfig.apiKey || !aiConfig.apiUrl) {
    return { ok: false, reason: "AI API key or URL is not configured" };
  }

  const rows = locale
    ? await db
        .select()
        .from(entryTranslations)
        .where(and(eq(entryTranslations.entryId, entryId), eq(entryTranslations.locale, locale)))
        .limit(1)
    : await db
        .select()
        .from(entryTranslations)
        .where(eq(entryTranslations.entryId, entryId))
        .limit(1);

  const tr = rows[0];
  if (!tr) {
    return { ok: false, reason: "Entry translation not found" };
  }

  const sourceText = (tr.plainText || tr.contentMd || tr.title).trim().slice(0, 8000);
  if (!sourceText) {
    return { ok: false, reason: "Entry content is empty" };
  }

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
            content:
              aiConfig.prompt || "Summarize the following article concisely in the same language.",
          },
          {
            role: "user",
            content: `${tr.title}\n\n${sourceText}`,
          },
        ],
      }),
      signal: AbortSignal.timeout(20000),
    });

    if (!response.ok) {
      return { ok: false, reason: `AI provider returned HTTP ${response.status}` };
    }

    const json = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const summaryText = json.choices?.[0]?.message?.content?.trim();
    if (!summaryText) {
      return { ok: false, reason: "AI response did not contain a summary" };
    }

    await db
      .update(entryTranslations)
      .set({ aiSummary: summaryText, updatedAt: new Date().toISOString() })
      .where(eq(entryTranslations.id, tr.id));

    await bumpCacheEpoch(db);
    return { ok: true, aiSummary: summaryText };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : "AI request failed" };
  }
}
