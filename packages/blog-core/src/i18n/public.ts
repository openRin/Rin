import { registerServerErrors, registerTranslations } from "@openrin/i18n";
import { blogPublic as enPublic } from "./dictionaries/en/public.ts";
import { blogPublic as jaPublic } from "./dictionaries/ja/public.ts";
import { blogPublic as zhCNPublic } from "./dictionaries/zh-CN/public.ts";
import { blogPublic as zhTWPublic } from "./dictionaries/zh-TW/public.ts";
import { blogServerErrors as enErrors } from "./errors/en.ts";
import { blogServerErrors as jaErrors } from "./errors/ja.ts";
import { blogServerErrors as zhCNErrors } from "./errors/zh-CN.ts";
import { blogServerErrors as zhTWErrors } from "./errors/zh-TW.ts";
import type {} from "./index.ts";

let registered = false;

/**
 * Register only Rin's public SSR/API translations and server error dictionaries
 * (omitting admin-only dictionaries to keep the Worker bundle lean).
 */
export function registerBlogPublicI18n(): void {
  if (registered) return;
  registered = true;

  registerTranslations("en", enPublic);
  registerTranslations("zh-CN", zhCNPublic);
  registerTranslations("zh-TW", zhTWPublic);
  registerTranslations("ja", jaPublic);

  registerServerErrors("en", enErrors);
  registerServerErrors("zh-CN", zhCNErrors);
  registerServerErrors("zh-TW", zhTWErrors);
  registerServerErrors("ja", jaErrors);
}
