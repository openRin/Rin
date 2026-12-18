import { registerTranslations } from "@openrin/i18n";
import { momentsPublic as enPublic } from "./dictionaries/en/public.ts";
import { momentsPublic as jaPublic } from "./dictionaries/ja/public.ts";
import { momentsPublic as zhCNPublic } from "./dictionaries/zh-CN/public.ts";
import { momentsPublic as zhTWPublic } from "./dictionaries/zh-TW/public.ts";
import type {} from "./index.ts";

let registered = false;

export function registerMomentsPublicI18n(): void {
  if (registered) return;
  registered = true;
  registerTranslations("en", enPublic);
  registerTranslations("zh-CN", zhCNPublic);
  registerTranslations("zh-TW", zhTWPublic);
  registerTranslations("ja", jaPublic);
}
