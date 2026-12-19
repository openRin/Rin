import type { TranslationSections } from "@openrin/i18n/async";
import type {} from "./index.ts";

export async function loadRevisionsAdminLocale(locale: string): Promise<TranslationSections> {
  switch (locale) {
    case "zh-TW":
      return (await import("./dictionaries/zh-TW.ts")).revisionsAdmin;
    case "en":
      return (await import("./dictionaries/en.ts")).revisionsAdmin;
    case "ja":
      return (await import("./dictionaries/ja.ts")).revisionsAdmin;
    default:
      return (await import("./dictionaries/zh-CN.ts")).revisionsAdmin;
  }
}
