import type { TranslationSections } from "@openrin/i18n/async";
import type {} from "./index.ts";

export async function loadR2MirrorAdminLocale(locale: string): Promise<TranslationSections> {
  switch (locale) {
    case "zh-TW":
      return (await import("./dictionaries/zh-TW.ts")).r2MirrorAdmin;
    case "en":
      return (await import("./dictionaries/en.ts")).r2MirrorAdmin;
    case "ja":
      return (await import("./dictionaries/ja.ts")).r2MirrorAdmin;
    default:
      return (await import("./dictionaries/zh-CN.ts")).r2MirrorAdmin;
  }
}
