import type { SupportedLocale } from "@openrin/contracts/lite";
import { registerTranslations, type TranslationSections } from "@openrin/i18n/async";
import type {} from "./index.ts";

const pendingByLocale = new Map<SupportedLocale, Promise<TranslationSections>>();

function normalizeAdminLocale(raw: string): SupportedLocale {
  if (raw === "en" || raw === "ja" || raw === "zh-CN" || raw === "zh-TW") {
    return raw;
  }
  return "zh-CN";
}

async function importBlogAdminLocale(locale: SupportedLocale): Promise<TranslationSections> {
  switch (locale) {
    case "zh-TW":
      return (await import("./dictionaries/zh-TW.ts")).blogTranslations;
    case "en":
      return (await import("./dictionaries/en.ts")).blogTranslations;
    case "ja":
      return (await import("./dictionaries/ja.ts")).blogTranslations;
    default:
      return (await import("./dictionaries/zh-CN.ts")).blogTranslations;
  }
}

/**
 * Dynamically load and register Rin's shared blog admin dictionaries
 * (`adminModules.mod_*` and `adminThemes.*`) for the requested locale.
 * Compatible with both direct calls and `admin.addLocaleLoader(loadBlogAdminLocale)`.
 */
export function loadBlogAdminLocale(
  locale: SupportedLocale | string,
): Promise<TranslationSections> {
  const normalized = normalizeAdminLocale(locale);
  const existing = pendingByLocale.get(normalized);
  if (existing) return existing;

  const task = importBlogAdminLocale(normalized)
    .then((sections) => {
      registerTranslations(normalized, sections);
      return sections;
    })
    .catch((err) => {
      pendingByLocale.delete(normalized);
      throw err;
    });

  pendingByLocale.set(normalized, task);
  return task;
}
