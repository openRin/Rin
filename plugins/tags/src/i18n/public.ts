import { registerTranslations } from "@openrin/i18n";
import { tagsPublic as enPublic } from "./dictionaries/en.ts";
import { tagsPublic as jaPublic } from "./dictionaries/ja.ts";
import { tagsPublic as zhCNPublic } from "./dictionaries/zh-CN.ts";
import { tagsPublic as zhTWPublic } from "./dictionaries/zh-TW.ts";
import type {} from "./index.ts";

let registered = false;

export function registerTagsPublicI18n(): void {
  if (registered) return;
  registered = true;
  registerTranslations("en", enPublic);
  registerTranslations("zh-CN", zhCNPublic);
  registerTranslations("zh-TW", zhTWPublic);
  registerTranslations("ja", jaPublic);
}
