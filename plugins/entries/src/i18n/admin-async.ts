import type { TranslationSections } from "@openrin/i18n/async";
import type {} from "./index.ts";

export async function loadEntriesAdminLocale(locale: string): Promise<TranslationSections> {
  switch (locale) {
    case "zh-TW":
      return (await import("./dictionaries/zh-TW/admin.ts")).entriesAdmin;
    case "en":
      return (await import("./dictionaries/en/admin.ts")).entriesAdmin;
    case "ja":
      return (await import("./dictionaries/ja/admin.ts")).entriesAdmin;
    default:
      return (await import("./dictionaries/zh-CN/admin.ts")).entriesAdmin;
  }
}
