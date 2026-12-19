import type { TranslationSections } from "@openrin/i18n/async";
import type {} from "./index.ts";

export async function loadCategoriesAdminLocale(locale: string): Promise<TranslationSections> {
  switch (locale) {
    case "zh-TW":
      return (await import("./dictionaries/zh-TW/admin.ts")).categoriesAdmin;
    case "en":
      return (await import("./dictionaries/en/admin.ts")).categoriesAdmin;
    case "ja":
      return (await import("./dictionaries/ja/admin.ts")).categoriesAdmin;
    default:
      return (await import("./dictionaries/zh-CN/admin.ts")).categoriesAdmin;
  }
}
