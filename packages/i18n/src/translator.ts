import type { SupportedLocale } from "@openrin/contracts";
import { en } from "./dictionaries/en.ts";
import { ja } from "./dictionaries/ja.ts";
import { type TranslationDictionary, zhCN } from "./dictionaries/zh-CN.ts";
import { zhTW } from "./dictionaries/zh-TW.ts";

export const DICTIONARIES: Record<SupportedLocale, TranslationDictionary> = {
  "zh-CN": zhCN,
  "zh-TW": zhTW,
  en,
  ja,
};

type Join<K, P> = K extends string ? (P extends string ? `${K}.${P}` : never) : never;

export type TranslationKey = {
  [Section in keyof TranslationDictionary]: Join<Section, keyof TranslationDictionary[Section]>;
}[keyof TranslationDictionary];

export type TranslateFn = (key: TranslationKey, params?: Record<string, string | number>) => string;

export function createTranslator(locale: SupportedLocale): TranslateFn {
  const dict = DICTIONARIES[locale] ?? zhCN;

  return (key, params) => {
    const [section, item] = key.split(".") as [keyof TranslationDictionary, string];
    const sectionObj = dict[section] as Record<string, string> | undefined;
    const fallbackSection = zhCN[section] as Record<string, string> | undefined;
    const template = sectionObj?.[item] ?? fallbackSection?.[item] ?? key;

    if (!params) {
      return template;
    }

    return template.replace(/\{\{(\w+)\}\}/g, (_, token: string) =>
      params[token] !== undefined ? String(params[token]) : `{{${token}}}`,
    );
  };
}
