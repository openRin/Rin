import type { SupportedLocale } from "@openrin/contracts/lite";
import { EN_SERVER_ERRORS, type ServerErrorKey } from "./errors/en.ts";
import { JA_SERVER_ERRORS } from "./errors/ja.ts";
import { ZH_CN_SERVER_ERRORS } from "./errors/zh-CN.ts";
import { ZH_TW_SERVER_ERRORS } from "./errors/zh-TW.ts";
import { normalizeLocaleTag } from "./routing.ts";

export type { ServerErrorKey } from "./errors/en.ts";

export const SERVER_ERROR_MESSAGES: Record<SupportedLocale, Record<ServerErrorKey, string>> = {
  en: EN_SERVER_ERRORS,
  "zh-CN": ZH_CN_SERVER_ERRORS,
  "zh-TW": ZH_TW_SERVER_ERRORS,
  ja: JA_SERVER_ERRORS,
};

export function isServerErrorKey(value: string): value is ServerErrorKey {
  return Object.hasOwn(EN_SERVER_ERRORS, value);
}

export function translateServerError(
  locale: SupportedLocale,
  key: ServerErrorKey,
  params?: Record<string, string | number>,
): string {
  const dict = SERVER_ERROR_MESSAGES[locale] ?? EN_SERVER_ERRORS;
  const template = dict[key] ?? EN_SERVER_ERRORS[key] ?? key;

  if (!params) {
    return template;
  }

  return template.replace(/\{\{(\w+)\}\}/g, (_, token: string) =>
    params[token] !== undefined ? String(params[token]) : `{{${token}}}`,
  );
}

export function matchLocaleTag(raw: string | null | undefined): SupportedLocale | null {
  if (!raw) {
    return null;
  }
  const direct = normalizeLocaleTag(raw);
  if (direct) {
    return direct;
  }

  const normalized = raw.trim().toLowerCase().replace(/_/g, "-");
  if (!normalized || normalized === "*") {
    return null;
  }

  if (
    normalized === "zh-tw" ||
    normalized === "zh-hk" ||
    normalized === "zh-mo" ||
    normalized.includes("hant")
  ) {
    return "zh-TW";
  }
  if (normalized === "zh" || normalized.startsWith("zh-")) {
    return "zh-CN";
  }
  if (normalized === "ja" || normalized.startsWith("ja-")) {
    return "ja";
  }
  if (normalized === "en" || normalized.startsWith("en-")) {
    return "en";
  }

  return null;
}

export function resolveRequestLocale(
  acceptLanguage?: string | null,
  explicitLocale?: string | null,
  fallback: SupportedLocale = "en",
): SupportedLocale {
  const explicitMatch = matchLocaleTag(explicitLocale);
  if (explicitMatch) {
    return explicitMatch;
  }

  if (acceptLanguage) {
    const candidates = acceptLanguage
      .split(",")
      .map((part, index) => {
        const [rawTag, ...params] = part.trim().split(";");
        let q = 1;
        for (const param of params) {
          const trimmed = param.trim();
          if (trimmed.startsWith("q=")) {
            const parsed = Number.parseFloat(trimmed.slice(2));
            if (Number.isFinite(parsed)) {
              q = parsed;
            }
          }
        }
        return { tag: rawTag?.trim() ?? "", q, index };
      })
      .filter((item) => item.tag && item.q > 0)
      .sort((a, b) => (b.q !== a.q ? b.q - a.q : a.index - b.index));

    for (const candidate of candidates) {
      const matched = matchLocaleTag(candidate.tag);
      if (matched) {
        return matched;
      }
    }
  }

  return fallback;
}
