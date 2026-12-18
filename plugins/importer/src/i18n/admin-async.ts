import type { TranslationSections } from "@openrin/i18n/async";
import type {} from "./index.ts";

export async function loadImporterAdminLocale(locale: string): Promise<TranslationSections> {
  switch (locale) {
    case "zh-TW":
      return (await import("./dictionaries/zh-TW.ts")).importerAdmin;
    case "en":
      return (await import("./dictionaries/en.ts")).importerAdmin;
    case "ja":
      return (await import("./dictionaries/ja.ts")).importerAdmin;
    default:
      return (await import("./dictionaries/zh-CN.ts")).importerAdmin;
  }
}
