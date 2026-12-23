import { createPluginI18nRegistrar } from "@openrin/blog-core/i18n";
import type { FlattenDictionaryKeys } from "@openrin/i18n";
import { analyticsAdmin as enAdmin } from "./dictionaries/en/admin.ts";
import { analyticsPublic as enPublic } from "./dictionaries/en/public.ts";
import { analyticsAdmin as jaAdmin } from "./dictionaries/ja/admin.ts";
import { analyticsPublic as jaPublic } from "./dictionaries/ja/public.ts";
import { analyticsAdmin as zhCNAdmin } from "./dictionaries/zh-CN/admin.ts";
import { analyticsPublic as zhCNPublic } from "./dictionaries/zh-CN/public.ts";
import { analyticsAdmin as zhTWAdmin } from "./dictionaries/zh-TW/admin.ts";
import { analyticsPublic as zhTWPublic } from "./dictionaries/zh-TW/public.ts";
import { analyticsServerErrors as enErrors } from "./errors/en.ts";
import { analyticsServerErrors as jaErrors } from "./errors/ja.ts";
import { analyticsServerErrors as zhCNErrors } from "./errors/zh-CN.ts";
import { analyticsServerErrors as zhTWErrors } from "./errors/zh-TW.ts";

export type AnalyticsTranslationKey =
  FlattenDictionaryKeys<typeof enPublic> | FlattenDictionaryKeys<typeof enAdmin>;
export type AnalyticsServerErrorKey = keyof typeof enErrors;

type AnalyticsKeyMap = {
  readonly [K in AnalyticsTranslationKey]: true;
};

type AnalyticsErrorMap = {
  readonly [K in AnalyticsServerErrorKey]: true;
};

declare module "@openrin/i18n" {
  interface I18nKeyRegistry extends AnalyticsKeyMap {}
  interface ServerErrorKeyRegistry extends AnalyticsErrorMap {}
}

export const registerAnalyticsI18n: () => void = createPluginI18nRegistrar({
  public: { en: enPublic, "zh-CN": zhCNPublic, "zh-TW": zhTWPublic, ja: jaPublic },
  admin: { en: enAdmin, "zh-CN": zhCNAdmin, "zh-TW": zhTWAdmin, ja: jaAdmin },
  errors: { en: enErrors, "zh-CN": zhCNErrors, "zh-TW": zhTWErrors, ja: jaErrors },
});
