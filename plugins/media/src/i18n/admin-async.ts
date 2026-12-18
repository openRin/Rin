import type { TranslationSections } from "@openrin/i18n/async";
import type {} from "./index.ts";

export async function loadMediaAdminLocale(locale: string): Promise<TranslationSections> {
  switch (locale) {
    case "zh-TW":
      return (await import("./dictionaries/zh-TW.ts")).mediaAdmin;
    case "en":
      return (await import("./dictionaries/en.ts")).mediaAdmin;
    case "ja":
      return (await import("./dictionaries/ja.ts")).mediaAdmin;
    default:
      return (await import("./dictionaries/zh-CN.ts")).mediaAdmin;
  }
}
