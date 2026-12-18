import type { SupportedLocale } from "@openrin/contracts/lite";
import {
  loadPublicTranslator,
  registerTranslations,
  type TranslateFn,
  type TranslationSections,
} from "@openrin/i18n/public";
import type {} from "./index.ts";

const loadedLocales = new Set<SupportedLocale>();

async function ensureSearchPublicLocale(locale: SupportedLocale): Promise<void> {
  if (loadedLocales.has(locale)) return;
  let sections: TranslationSections;
  switch (locale) {
    case "zh-TW":
      sections = (await import("./dictionaries/zh-TW.ts")).searchPublic;
      break;
    case "en":
      sections = (await import("./dictionaries/en.ts")).searchPublic;
      break;
    case "ja":
      sections = (await import("./dictionaries/ja.ts")).searchPublic;
      break;
    default:
      sections = (await import("./dictionaries/zh-CN.ts")).searchPublic;
      break;
  }
  registerTranslations(locale, sections);
  loadedLocales.add(locale);
}

export async function loadSearchPublicTranslator(locale: SupportedLocale): Promise<TranslateFn> {
  const loaders: Promise<unknown>[] = [ensureSearchPublicLocale(locale)];
  if (locale !== "zh-CN") {
    loaders.push(ensureSearchPublicLocale("zh-CN"));
  }
  const [t] = await Promise.all([loadPublicTranslator(locale), ...loaders]);
  return t;
}

export type { TranslateFn };
