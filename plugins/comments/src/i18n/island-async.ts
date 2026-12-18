import type { SupportedLocale } from "@openrin/contracts/lite";
import {
  loadPublicTranslator,
  registerTranslations,
  type TranslateFn,
  type TranslationSections,
} from "@openrin/i18n/public";
import type {} from "./index.ts";

const loadedLocales = new Set<SupportedLocale>();

async function ensureCommentsPublicLocale(locale: SupportedLocale): Promise<void> {
  if (loadedLocales.has(locale)) return;
  let sections: TranslationSections;
  switch (locale) {
    case "zh-TW":
      sections = (await import("./dictionaries/zh-TW/public.ts")).commentsPublic;
      break;
    case "en":
      sections = (await import("./dictionaries/en/public.ts")).commentsPublic;
      break;
    case "ja":
      sections = (await import("./dictionaries/ja/public.ts")).commentsPublic;
      break;
    default:
      sections = (await import("./dictionaries/zh-CN/public.ts")).commentsPublic;
      break;
  }
  registerTranslations(locale, sections);
  loadedLocales.add(locale);
}

export async function loadCommentsPublicTranslator(locale: SupportedLocale): Promise<TranslateFn> {
  const loaders: Promise<unknown>[] = [ensureCommentsPublicLocale(locale)];
  if (locale !== "zh-CN") {
    loaders.push(ensureCommentsPublicLocale("zh-CN"));
  }
  const [t] = await Promise.all([loadPublicTranslator(locale), ...loaders]);
  return t;
}

export type { TranslateFn };
