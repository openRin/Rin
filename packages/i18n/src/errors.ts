import type { SupportedLocale } from "@openrin/contracts/lite";
import { EN_SERVER_ERRORS, type ServerErrorKey } from "./errors/en.ts";
import { JA_SERVER_ERRORS } from "./errors/ja.ts";
import { ZH_CN_SERVER_ERRORS } from "./errors/zh-CN.ts";
import { ZH_TW_SERVER_ERRORS } from "./errors/zh-TW.ts";
import { matchLocaleTag, resolveRequestLocale } from "./routing.ts";

export type { ServerErrorKey } from "./errors/en.ts";
export { matchLocaleTag, resolveRequestLocale };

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
