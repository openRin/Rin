import type { SupportedLocale } from "@openrin/contracts";
import { DEFAULT_WORKERS_AI_MODEL } from "@openrin/contracts/ai-constants";
import { readSetting, SETTING_KEYS } from "@openrin/core";
import type { RinDatabase } from "@openrin/db";
import { translateServerError } from "@openrin/i18n/errors";
import { resolveWorkersAi } from "./cf-bindings.ts";
import type { RinEnv } from "./env.ts";
import type { StoredAiConfig } from "./settings-store.ts";

export { DEFAULT_WORKERS_AI_MODEL };

export function resolveWorkersAiModel(aiConfig: StoredAiConfig): string {
  const explicit = aiConfig.workersAiModel?.trim();
  if (explicit) {
    return explicit;
  }
  const legacy = aiConfig.model?.trim() ?? "";
  if (legacy.startsWith("@cf/") || legacy.startsWith("@hf/")) {
    return legacy;
  }
  return DEFAULT_WORKERS_AI_MODEL;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface AiChatCompletionOptions {
  messages: ChatMessage[];
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  uiLocale?: SupportedLocale;
  preloadedAiConfig?: StoredAiConfig;
}

export type AiChatCompletionResult =
  | { ok: true; text: string; provider: "workers-ai" | "external-api" }
  | { ok: false; reason: string };

export function stripReasoningTags(text: string): string {
  return text
    .replace(/<(think|thinking|reasoning)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<(?:think|thinking|reasoning)\b[^>]*>[\s\S]*$/gi, "")
    .trim();
}

function extractWorkersAiText(raw: unknown): string {
  if (typeof raw === "string") {
    return stripReasoningTags(raw);
  }
  if (!raw || typeof raw !== "object") {
    return "";
  }
  const obj = raw as {
    response?: unknown;
    result?: { response?: unknown };
    choices?: Array<{ message?: { content?: unknown }; text?: unknown }>;
  };
  if (typeof obj.response === "string" && obj.response.trim()) {
    return stripReasoningTags(obj.response);
  }
  if (typeof obj.result?.response === "string" && obj.result.response.trim()) {
    return stripReasoningTags(obj.result.response);
  }
  const choice = obj.choices?.[0];
  if (typeof choice?.message?.content === "string" && choice.message.content.trim()) {
    return stripReasoningTags(choice.message.content);
  }
  if (typeof choice?.text === "string" && choice.text.trim()) {
    return stripReasoningTags(choice.text);
  }
  return "";
}

async function callWorkersAi(
  aiBinding: Ai,
  configuredModel: string,
  options: AiChatCompletionOptions,
): Promise<{ ok: true; text: string } | { ok: false; reason: string }> {
  const uiLocale = options.uiLocale ?? "en";
  const model = configuredModel.trim() || DEFAULT_WORKERS_AI_MODEL;

  try {
    const runner = aiBinding as unknown as {
      run: (modelId: string, input: Record<string, unknown>) => Promise<unknown>;
    };
    const payload: Record<string, unknown> = {
      messages: options.messages,
      temperature: options.temperature ?? 0.3,
    };
    if (options.maxTokens !== undefined) {
      payload.max_tokens = options.maxTokens;
    }
    const raw = await runner.run(model, payload);
    const text = extractWorkersAiText(raw);
    if (!text) {
      return { ok: false, reason: translateServerError(uiLocale, "ai.emptySummary") };
    }
    return { ok: true, text };
  } catch (err) {
    return {
      ok: false,
      reason:
        err instanceof Error ? err.message : translateServerError(uiLocale, "ai.summaryFailed"),
    };
  }
}

async function callExternalOpenAi(
  aiConfig: StoredAiConfig,
  options: AiChatCompletionOptions,
): Promise<{ ok: true; text: string } | { ok: false; reason: string }> {
  const uiLocale = options.uiLocale ?? "en";
  const endpoint = `${aiConfig.apiUrl.replace(/\/+$/, "")}/chat/completions`;
  try {
    const body: Record<string, unknown> = {
      model: aiConfig.model || "gpt-4o-mini",
      temperature: options.temperature ?? 0.3,
      messages: options.messages,
    };
    if (options.maxTokens !== undefined) {
      body.max_tokens = options.maxTokens;
    }

    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${aiConfig.apiKey}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(options.timeoutMs ?? 20000),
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
    const rawText = json.choices?.[0]?.message?.content;
    const text = typeof rawText === "string" ? stripReasoningTags(rawText) : "";
    if (!text) {
      return { ok: false, reason: translateServerError(uiLocale, "ai.emptySummary") };
    }
    return { ok: true, text };
  } catch (err) {
    return {
      ok: false,
      reason:
        err instanceof Error ? err.message : translateServerError(uiLocale, "ai.summaryFailed"),
    };
  }
}

export async function runAiChatCompletion(
  db: D1Database | RinDatabase,
  env: RinEnv | undefined,
  options: AiChatCompletionOptions,
): Promise<AiChatCompletionResult> {
  const uiLocale = options.uiLocale ?? "en";
  const aiConfig =
    options.preloadedAiConfig ??
    (await readSetting<StoredAiConfig>(db as D1Database, SETTING_KEYS.AI_CONFIG, {
      apiUrl: "https://api.openai.com/v1",
      model: "gpt-4o-mini",
      prompt: "Summarize the following article concisely.",
      apiKey: "",
    }));

  const workersAi = env ? resolveWorkersAi(env) : null;
  const hasExternal = Boolean(aiConfig.apiKey?.trim() && aiConfig.apiUrl?.trim());
  const prefersWorkersAiModel =
    aiConfig.model?.trim().startsWith("@cf/") || aiConfig.model?.trim().startsWith("@hf/");

  if (!workersAi && !hasExternal) {
    return { ok: false, reason: translateServerError(uiLocale, "ai.notConfigured") };
  }

  const order: Array<"workers-ai" | "external-api"> =
    workersAi && (!hasExternal || prefersWorkersAiModel)
      ? hasExternal
        ? ["workers-ai", "external-api"]
        : ["workers-ai"]
      : workersAi
        ? ["external-api", "workers-ai"]
        : ["external-api"];

  let primaryError = "";

  for (const provider of order) {
    const res =
      provider === "workers-ai"
        ? await callWorkersAi(workersAi!.binding, resolveWorkersAiModel(aiConfig), options)
        : await callExternalOpenAi(aiConfig, options);

    if (res.ok) {
      return { ok: true, text: res.text, provider };
    }
    if (!primaryError) {
      primaryError = res.reason;
    }
  }

  return {
    ok: false,
    reason: primaryError,
  };
}
