import type { SupportedLocale } from "@openrin/contracts/lite";
import { registerTranslations, type TranslationSections } from "@openrin/i18n/async";
import type {} from "./index.ts";

const pendingByLocale = new Map<SupportedLocale, Promise<void>>();

async function importBlogAdminLocale(locale: SupportedLocale): Promise<TranslationSections> {
  switch (locale) {
    case "zh-TW":
      return (await import("./dictionaries/zh-TW/index.ts")).blogTranslations;
    case "en":
      return (await import("./dictionaries/en/index.ts")).blogTranslations;
    case "ja":
      return (await import("./dictionaries/ja/index.ts")).blogTranslations;
    default:
      return (await import("./dictionaries/zh-CN/index.ts")).blogTranslations;
  }
}

/**
 * Dynamically load and register Rin's blog admin + public dictionaries
 * for only the requested locale so the Admin SPA downloads one locale at a time.
 */
export function loadBlogAdminLocale(locale: SupportedLocale): Promise<void> {
  const existing = pendingByLocale.get(locale);
  if (existing) return existing;

  const task = importBlogAdminLocale(locale)
    .then((sections) => {
      registerTranslations(locale, sections);
    })
    .catch((err) => {
      pendingByLocale.delete(locale);
      throw err;
    });

  pendingByLocale.set(locale, task);
  return task;
}
