import { registerServerErrors, registerTranslations } from "@openrin/i18n";
import { blogTranslations as enTranslations } from "./dictionaries/en/index.ts";
import { blogTranslations as jaTranslations } from "./dictionaries/ja/index.ts";
import { blogTranslations as zhCNTranslations } from "./dictionaries/zh-CN/index.ts";
import { blogTranslations as zhTWTranslations } from "./dictionaries/zh-TW/index.ts";
import { blogServerErrors as enErrors } from "./errors/en.ts";
import { blogServerErrors as jaErrors } from "./errors/ja.ts";
import { blogServerErrors as zhCNErrors } from "./errors/zh-CN.ts";
import { blogServerErrors as zhTWErrors } from "./errors/zh-TW.ts";

let registered = false;

export function registerBlogI18n(): void {
  if (registered) return;
  registered = true;

  registerTranslations("en", enTranslations);
  registerTranslations("zh-CN", zhCNTranslations);
  registerTranslations("zh-TW", zhTWTranslations);
  registerTranslations("ja", jaTranslations);

  registerServerErrors("en", enErrors);
  registerServerErrors("zh-CN", zhCNErrors);
  registerServerErrors("zh-TW", zhTWErrors);
  registerServerErrors("ja", jaErrors);
}
