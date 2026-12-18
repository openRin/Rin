import type { AiTranslateInput, AiTranslateResponse } from "@openrin/blog-core/contracts";
import { LOCALE_LABELS, type SupportedLocale } from "@openrin/contracts";
import type { RinDatabase } from "@openrin/db";
import { translateServerError } from "@openrin/i18n/errors";
import type { RinEnv } from "@openrin/server";
import { type ChatMessage, runAiChatCompletion } from "@openrin/server/ai-provider";
import type { StoredAiConfig } from "@openrin/server/settings-store";

function stripJsonCodeFence(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i);
  return fenced?.[1] ? fenced[1].trim() : trimmed;
}

export async function translateWithAi(
  db: RinDatabase,
  input: AiTranslateInput,
  uiLocale: SupportedLocale = "en",
  env?: RinEnv,
  preloadedAiConfig?: StoredAiConfig,
): Promise<AiTranslateResponse> {
  const sourceName = LOCALE_LABELS[input.sourceLocale];
  const targetName = LOCALE_LABELS[input.targetLocale];
  const extraInstruction = input.instructions?.trim()
    ? ` Additional user instructions: ${input.instructions.trim()}`
    : "";

  const isBlockMode = Array.isArray(input.blocks) && input.blocks.length > 0;
  const hasAiSummary = Boolean(input.aiSummary?.trim());

  let messages: ChatMessage[];
  if (isBlockMode) {
    messages = [
      {
        role: "system",
        content:
          `Translate each Markdown block in the provided JSON array "blocks" from ${sourceName} (${input.sourceLocale}) to ${targetName} (${input.targetLocale}). ` +
          "Preserve all Markdown syntax, fenced code blocks, code identifiers, LaTeX math, Mermaid diagrams, and URLs untouched. " +
          `Return strictly a valid JSON object {"blocks": [...]} with exact length ${input.blocks!.length}, without extra commentary.${extraInstruction}`,
      },
      {
        role: "user",
        content: JSON.stringify({ blocks: input.blocks }),
      },
    ];
  } else if (input.kind === "entry") {
    const keysDesc = hasAiSummary
      ? '"title", "summary", "aiSummary", and "contentMd"'
      : '"title", "summary", and "contentMd"';
    const userPayload: Record<string, string> = {
      title: input.title ?? "",
      summary: input.summary ?? "",
      contentMd: input.contentMd ?? "",
    };
    if (hasAiSummary) {
      userPayload.aiSummary = input.aiSummary ?? "";
    }
    messages = [
      {
        role: "system",
        content:
          `Translate the provided blog entry from ${sourceName} (${input.sourceLocale}) to ${targetName} (${input.targetLocale}). ` +
          "Preserve all Markdown syntax, fenced code blocks, code identifiers, LaTeX math, Mermaid diagrams, and URLs untouched. " +
          `Return strictly a valid JSON object with exact string keys ${keysDesc}, without extra commentary.${extraInstruction}`,
      },
      {
        role: "user",
        content: JSON.stringify(userPayload),
      },
    ];
  } else {
    messages = [
      {
        role: "system",
        content:
          `Translate the provided short note from ${sourceName} (${input.sourceLocale}) to ${targetName} (${input.targetLocale}). ` +
          `Preserve all Markdown formatting, code snippets, and URLs untouched. Return only the translated Markdown text.${extraInstruction}`,
      },
      {
        role: "user",
        content: input.contentMd ?? "",
      },
    ];
  }

  const completion = await runAiChatCompletion(db, env, {
    messages,
    temperature: 0.2,
    timeoutMs: 45000,
    uiLocale,
    preloadedAiConfig,
  });

  if (!completion.ok) {
    return { ok: false, reason: completion.reason };
  }

  const rawContent = completion.text;

  if (isBlockMode) {
    try {
      const parsed = JSON.parse(stripJsonCodeFence(rawContent)) as { blocks?: unknown };
      if (!Array.isArray(parsed.blocks) || parsed.blocks.length !== input.blocks!.length) {
        return { ok: false, reason: translateServerError(uiLocale, "ai.blockLengthMismatch") };
      }
      const blocks = parsed.blocks.map((item, idx) =>
        typeof item === "string" && item.trim() ? item : (input.blocks![idx] ?? ""),
      );
      return { ok: true, blocks };
    } catch {
      return { ok: false, reason: translateServerError(uiLocale, "ai.parseBlockFailed") };
    }
  }

  if (input.kind === "moment") {
    return { ok: true, contentMd: rawContent };
  }

  try {
    const parsed = JSON.parse(stripJsonCodeFence(rawContent)) as {
      title?: unknown;
      summary?: unknown;
      aiSummary?: unknown;
      contentMd?: unknown;
    };
    const contentMd =
      typeof parsed.contentMd === "string" && parsed.contentMd.trim()
        ? parsed.contentMd
        : (input.contentMd ?? "");
    return {
      ok: true,
      title: typeof parsed.title === "string" ? parsed.title.trim() : "",
      summary: typeof parsed.summary === "string" ? parsed.summary.trim() : "",
      aiSummary: typeof parsed.aiSummary === "string" ? parsed.aiSummary.trim() : undefined,
      contentMd,
    };
  } catch {
    return { ok: false, reason: translateServerError(uiLocale, "ai.parseResponseFailed") };
  }
}
