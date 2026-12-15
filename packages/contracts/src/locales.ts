import * as v from "valibot";

export const SUPPORTED_LOCALES = ["zh-CN", "zh-TW", "en", "ja"] as const;
export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];

export const SupportedLocaleSchema = v.picklist(SUPPORTED_LOCALES);

export const LOCALE_LABELS: Record<SupportedLocale, string> = {
  "zh-CN": "简体中文",
  "zh-TW": "繁體中文",
  en: "English",
  ja: "日本語",
};

export const LOCALE_URL_SEGMENTS: Record<SupportedLocale, string> = {
  "zh-CN": "zh-cn",
  "zh-TW": "zh-tw",
  en: "en",
  ja: "ja",
};

export interface I18nSettings {
  defaultLocale: SupportedLocale;
  enabledLocales: SupportedLocale[];
  showUntranslatedInList: boolean;
}

export const I18nSettingsSchema = v.object({
  defaultLocale: SupportedLocaleSchema,
  enabledLocales: v.pipe(v.array(SupportedLocaleSchema), v.minLength(1)),
  showUntranslatedInList: v.boolean(),
});
