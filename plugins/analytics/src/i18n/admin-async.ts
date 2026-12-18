import type { TranslationSections } from "@openrin/i18n/async";
import type {} from "./index.ts";

export async function loadAnalyticsAdminLocale(locale: string): Promise<TranslationSections> {
  switch (locale) {
    case "zh-TW":
      return (await import("./dictionaries/zh-TW/admin.ts")).analyticsAdmin;
    case "en":
      return (await import("./dictionaries/en/admin.ts")).analyticsAdmin;
    case "ja":
      return (await import("./dictionaries/ja/admin.ts")).analyticsAdmin;
    default:
      return (await import("./dictionaries/zh-CN/admin.ts")).analyticsAdmin;
  }
}
