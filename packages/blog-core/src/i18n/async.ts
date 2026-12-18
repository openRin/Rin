import type { SupportedLocale } from "@openrin/contracts/lite";
import {
  loadPublicTranslator,
  registerTranslations,
  type TranslateFn,
  type TranslationSections,
} from "@openrin/i18n/public";
import type {} from "./index.ts";

const loadedPublicLocales = new Set<SupportedLocale>();

async function ensureBlogPublicLocale(locale: SupportedLocale): Promise<void> {
  if (loadedPublicLocales.has(locale)) return;
  let sections: TranslationSections;
  switch (locale) {
    case "zh-TW":
      sections = (await import("./dictionaries/zh-TW/public.ts")).blogPublic;
      break;
    case "en":
      sections = (await import("./dictionaries/en/public.ts")).blogPublic;
      break;
    case "ja":
      sections = (await import("./dictionaries/ja/public.ts")).blogPublic;
      break;
    default:
      sections = (await import("./dictionaries/zh-CN/public.ts")).blogPublic;
      break;
  }
  registerTranslations(locale, sections);
  loadedPublicLocales.add(locale);
}

/**
 * Load an async translator with public SDK dictionaries and Rin's public
 * blog dictionaries (`friends`, `comments`, `search`, `nav`, `entry`, etc.)
 * lazily registered for the requested locale (with `zh-CN` fallback).
 */
export async function loadBlogPublicTranslator(locale: SupportedLocale): Promise<TranslateFn> {
  const loaders: Promise<unknown>[] = [ensureBlogPublicLocale(locale)];
  if (locale !== "zh-CN") {
    loaders.push(ensureBlogPublicLocale("zh-CN"));
  }
  const [t] = await Promise.all([loadPublicTranslator(locale), ...loaders]);
  return t;
}

export type { TranslateFn };
