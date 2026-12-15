import type { SupportedLocale } from "@openrin/contracts/lite";
import type { TranslationDictionary } from "./dictionaries/zh-CN.ts";
import type { TranslateFn, TranslationKey } from "./translator.ts";

export type { TranslateFn, TranslationKey };

const loadedDicts = new Map<SupportedLocale, TranslationDictionary>();

async function loadDictionary(locale: SupportedLocale): Promise<TranslationDictionary> {
  const cached = loadedDicts.get(locale);
  if (cached) {
    return cached;
  }

  let dict: TranslationDictionary;
  switch (locale) {
    case "zh-TW":
      dict = (await import("./dictionaries/zh-TW.ts")).zhTW;
      break;
    case "en":
      dict = (await import("./dictionaries/en.ts")).en;
      break;
    case "ja":
      dict = (await import("./dictionaries/ja.ts")).ja;
      break;
    default:
      dict = (await import("./dictionaries/zh-CN.ts")).zhCN;
      break;
  }

  loadedDicts.set(locale, dict);
  return dict;
}

export async function loadTranslator(locale: SupportedLocale): Promise<TranslateFn> {
  const dict = await loadDictionary(locale);

  return (key, params) => {
    const [section, item] = key.split(".") as [keyof TranslationDictionary, string];
    const sectionObj = dict[section] as Record<string, string> | undefined;
    const fallbackDict = locale === "zh-CN" ? dict : loadedDicts.get("zh-CN");
    const fallbackSection = fallbackDict?.[section] as Record<string, string> | undefined;
    const template = sectionObj?.[item] ?? fallbackSection?.[item] ?? key;

    if (!params) {
      return template;
    }

    return template.replace(/\{\{(\w+)\}\}/g, (_, token: string) =>
      params[token] !== undefined ? String(params[token]) : `{{${token}}}`,
    );
  };
}
