import type { TranslationSections } from "@openrin/i18n/async";
import type {} from "./index.ts";

export async function loadFriendsAdminLocale(locale: string): Promise<TranslationSections> {
  switch (locale) {
    case "zh-TW":
      return (await import("./dictionaries/zh-TW/admin.ts")).friendsAdmin;
    case "en":
      return (await import("./dictionaries/en/admin.ts")).friendsAdmin;
    case "ja":
      return (await import("./dictionaries/ja/admin.ts")).friendsAdmin;
    default:
      return (await import("./dictionaries/zh-CN/admin.ts")).friendsAdmin;
  }
}
