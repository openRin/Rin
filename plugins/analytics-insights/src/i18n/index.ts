import {
  type AssertExactDictionary,
  type FlattenDictionaryKeys,
  registerTranslations,
} from "@openrin/i18n";
import { analyticsInsightsAdmin as enAdmin } from "./dictionaries/en.ts";
import { analyticsInsightsAdmin as jaAdmin } from "./dictionaries/ja.ts";
import { analyticsInsightsAdmin as zhCNAdmin } from "./dictionaries/zh-CN.ts";
import { analyticsInsightsAdmin as zhTWAdmin } from "./dictionaries/zh-TW.ts";

type _ExactZhCNAdmin = AssertExactDictionary<typeof enAdmin, typeof zhCNAdmin>;
type _ExactZhTWAdmin = AssertExactDictionary<typeof enAdmin, typeof zhTWAdmin>;
type _ExactJaAdmin = AssertExactDictionary<typeof enAdmin, typeof jaAdmin>;
void (null as unknown as _ExactZhCNAdmin | _ExactZhTWAdmin | _ExactJaAdmin);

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

let registered = false;

export function registerAnalyticsInsightsI18n(): void {
  if (registered) return;
  registered = true;
  registerTranslations("en", enAdmin);
  registerTranslations("zh-CN", zhCNAdmin);
  registerTranslations("zh-TW", zhTWAdmin);
  registerTranslations("ja", jaAdmin);
}
