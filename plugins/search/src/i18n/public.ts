import { registerTranslations } from "@openrin/i18n";
import { searchPublic as enPublic } from "./dictionaries/en.ts";
import { searchPublic as jaPublic } from "./dictionaries/ja.ts";
import { searchPublic as zhCNPublic } from "./dictionaries/zh-CN.ts";
import { searchPublic as zhTWPublic } from "./dictionaries/zh-TW.ts";
import type {} from "./index.ts";

let registered = false;

export function registerSearchPublicI18n(): void {
  if (registered) return;
  registered = true;
  registerTranslations("en", enPublic);
  registerTranslations("zh-CN", zhCNPublic);
  registerTranslations("zh-TW", zhTWPublic);
  registerTranslations("ja", jaPublic);
}
