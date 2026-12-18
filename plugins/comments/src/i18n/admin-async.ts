import type { TranslationSections } from "@openrin/i18n/async";
import type {} from "./index.ts";

export async function loadCommentsAdminLocale(locale: string): Promise<TranslationSections> {
  switch (locale) {
    case "zh-TW":
      return (await import("./dictionaries/zh-TW/admin.ts")).commentsAdmin;
    case "en":
      return (await import("./dictionaries/en/admin.ts")).commentsAdmin;
    case "ja":
      return (await import("./dictionaries/ja/admin.ts")).commentsAdmin;
    default:
      return (await import("./dictionaries/zh-CN/admin.ts")).commentsAdmin;
  }
}
