import { type AiTranslateInput, type AiTranslateResponse, LOCALE_LABELS } from "@rin/contracts";
import { readSetting, SETTING_KEYS } from "@rin/core";
import type { RinDatabase } from "@rin/db";
import type { StoredAiConfig } from "./routes/admin-settings.ts";

function stripJsonCodeFence(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i);
  return fenced?.[1] ? fenced[1].trim() : trimmed;
}

export async function translateWithAi(
  db: RinDatabase,
  input: AiTranslateInput,
): Promise<AiTranslateResponse> {
  const aiConfig = await readSetting<StoredAiConfig>(db, SETTING_KEYS.AI_CONFIG, {
    apiUrl: "https://api.openai.com/v1",
    model: "gpt-4o-mini",
    prompt: "",
    apiKey: "",
  });

  if (!aiConfig.apiKey || !aiConfig.apiUrl) {
    return { ok: false, reason: "AI API key or URL is not configured" };
  }

  const sourceName = LOCALE_LABELS[input.sourceLocale];
  const targetName = LOCALE_LABELS[input.targetLocale];
  const endpoint = `${aiConfig.apiUrl.replace(/\/+$/, "")}/chat/completions`;

  const messages =
    input.kind === "entry"
      ? [
          {
            role: "system",
            content:
              `Translate the provided blog entry from ${sourceName} (${input.sourceLocale}) to ${targetName} (${input.targetLocale}). ` +
              "Preserve all Markdown syntax, fenced code blocks, code identifiers, LaTeX math, Mermaid diagrams, and URLs untouched. " +
              'Return strictly a valid JSON object with exact string keys "title", "summary", and "contentMd", without extra commentary.',
          },
          {
            role: "user",
            content: JSON.stringify({
              title: input.title ?? "",
              summary: input.summary ?? "",
              contentMd: input.contentMd,
            }),
          },
        ]
      : [
          {
            role: "system",
            content:
              `Translate the provided short note from ${sourceName} (${input.sourceLocale}) to ${targetName} (${input.targetLocale}). ` +
              "Preserve all Markdown formatting, code snippets, and URLs untouched. Return only the translated Markdown text.",
          },
          {
            role: "user",
            content: input.contentMd,
          },
        ];

  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${aiConfig.apiKey}`,
      },
      body: JSON.stringify({
        model: aiConfig.model || "gpt-4o-mini",
        temperature: 0.2,
        messages,
      }),
      signal: AbortSignal.timeout(45000),
    });

    if (!response.ok) {
      return { ok: false, reason: `AI provider returned HTTP ${response.status}` };
    }

    const json = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const rawContent = json.choices?.[0]?.message?.content?.trim();
    if (!rawContent) {
      return { ok: false, reason: "AI response did not contain translated content" };
    }

    if (input.kind === "moment") {
      return { ok: true, contentMd: rawContent };
    }

    try {
      const parsed = JSON.parse(stripJsonCodeFence(rawContent)) as {
        title?: unknown;
        summary?: unknown;
        contentMd?: unknown;
      };
      const contentMd =
        typeof parsed.contentMd === "string" && parsed.contentMd.trim()
          ? parsed.contentMd
          : input.contentMd;
      return {
        ok: true,
        title: typeof parsed.title === "string" ? parsed.title.trim() : "",
        summary: typeof parsed.summary === "string" ? parsed.summary.trim() : "",
        contentMd,
      };
    } catch {
      return { ok: false, reason: "Failed to parse JSON translation response from AI provider" };
    }
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : "AI translation failed" };
  }
}
