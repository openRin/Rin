import type { SupportedLocale } from "@openrin/contracts/lite";
import {
  loadPublicTranslator,
  registerTranslations,
  type TranslateFn,
  type TranslationSections,
} from "@openrin/i18n/public";
import type {} from "./index.ts";

const loadedLocales = new Set<SupportedLocale>();

async function ensureFriendsPublicLocale(locale: SupportedLocale): Promise<void> {
  if (loadedLocales.has(locale)) return;
  let sections: TranslationSections;
  switch (locale) {
    case "zh-TW":
      sections = (await import("./dictionaries/zh-TW/public.ts")).friendsPublic;
      break;
    case "en":
      sections = (await import("./dictionaries/en/public.ts")).friendsPublic;
      break;
    case "ja":
      sections = (await import("./dictionaries/ja/public.ts")).friendsPublic;
      break;
    default:
      sections = (await import("./dictionaries/zh-CN/public.ts")).friendsPublic;
      break;
  }
  registerTranslations(locale, sections);
  loadedLocales.add(locale);
}

export async function loadFriendsPublicTranslator(locale: SupportedLocale): Promise<TranslateFn> {
  const loaders: Promise<unknown>[] = [ensureFriendsPublicLocale(locale)];
  if (locale !== "zh-CN") {
    loaders.push(ensureFriendsPublicLocale("zh-CN"));
  }
  const [t] = await Promise.all([loadPublicTranslator(locale), ...loaders]);
  return t;
}

export type { TranslateFn };
