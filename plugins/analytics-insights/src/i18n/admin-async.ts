import type { TranslationSections } from "@openrin/i18n/async";
import type {} from "./index.ts";

export async function loadAnalyticsInsightsAdminLocale(
  locale: string,
): Promise<TranslationSections> {
  switch (locale) {
    case "zh-TW":
      return (await import("./dictionaries/zh-TW.ts")).analyticsInsightsAdmin;
    case "en":
      return (await import("./dictionaries/en.ts")).analyticsInsightsAdmin;
    case "ja":
      return (await import("./dictionaries/ja.ts")).analyticsInsightsAdmin;
    default:
      return (await import("./dictionaries/zh-CN.ts")).analyticsInsightsAdmin;
  }
}
