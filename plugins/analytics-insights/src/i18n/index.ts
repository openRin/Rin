import { createPluginI18nRegistrar } from "@openrin/blog-core/i18n";
import type { FlattenDictionaryKeys } from "@openrin/i18n";
import { analyticsInsightsAdmin as enAdmin } from "./dictionaries/en.ts";
import { analyticsInsightsAdmin as jaAdmin } from "./dictionaries/ja.ts";
import { analyticsInsightsAdmin as zhCNAdmin } from "./dictionaries/zh-CN.ts";
import { analyticsInsightsAdmin as zhTWAdmin } from "./dictionaries/zh-TW.ts";

export type AnalyticsInsightsTranslationKey = FlattenDictionaryKeys<typeof enAdmin>;

type AnalyticsInsightsKeyMap = {
  readonly [K in AnalyticsInsightsTranslationKey]: true;
};

type AnalyticsInsightsExternalErrorMap = {
  readonly "analytics.invalidTimeRange": true;
};

declare module "@openrin/i18n" {
  interface I18nKeyRegistry extends AnalyticsInsightsKeyMap {}
  interface ServerErrorKeyRegistry extends AnalyticsInsightsExternalErrorMap {}
}

export const registerAnalyticsInsightsI18n: () => void = createPluginI18nRegistrar({
  admin: { en: enAdmin, "zh-CN": zhCNAdmin, "zh-TW": zhTWAdmin, ja: jaAdmin },
});
