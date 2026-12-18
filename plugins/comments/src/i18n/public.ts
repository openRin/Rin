import { registerTranslations } from "@openrin/i18n";
import { commentsPublic as enPublic } from "./dictionaries/en/public.ts";
import { commentsPublic as jaPublic } from "./dictionaries/ja/public.ts";
import { commentsPublic as zhCNPublic } from "./dictionaries/zh-CN/public.ts";
import { commentsPublic as zhTWPublic } from "./dictionaries/zh-TW/public.ts";
import type {} from "./index.ts";

let registered = false;

export function registerCommentsPublicI18n(): void {
  if (registered) return;
  registered = true;
  registerTranslations("en", enPublic);
  registerTranslations("zh-CN", zhCNPublic);
  registerTranslations("zh-TW", zhTWPublic);
  registerTranslations("ja", jaPublic);
}
