import type { TranslationSections } from "@openrin/i18n/async";
import type {} from "./index.ts";

export async function loadMomentsAdminLocale(locale: string): Promise<TranslationSections> {
  switch (locale) {
    case "zh-TW":
      return (await import("./dictionaries/zh-TW/admin.ts")).momentsAdmin;
    case "en":
      return (await import("./dictionaries/en/admin.ts")).momentsAdmin;
    case "ja":
      return (await import("./dictionaries/ja/admin.ts")).momentsAdmin;
    default:
      return (await import("./dictionaries/zh-CN/admin.ts")).momentsAdmin;
  }
}
