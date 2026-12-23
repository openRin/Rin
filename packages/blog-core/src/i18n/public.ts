import { registerServerErrors } from "@openrin/i18n/errors";
import { blogServerErrors as enErrors } from "./errors/en.ts";
import { blogServerErrors as jaErrors } from "./errors/ja.ts";
import { blogServerErrors as zhCNErrors } from "./errors/zh-CN.ts";
import { blogServerErrors as zhTWErrors } from "./errors/zh-TW.ts";
import type {} from "./index.ts";

export type LocaleServerErrors = Record<"en" | "zh-CN" | "zh-TW" | "ja", Record<string, string>>;

/**
 * Create an idempotent registrar for a plugin's 4-locale server error dictionaries.
 */
export function createServerErrorRegistrar(errors: LocaleServerErrors): () => void {
  let registered = false;
  return () => {
    if (registered) return;
    registered = true;
    registerServerErrors("en", errors.en);
    registerServerErrors("zh-CN", errors["zh-CN"]);
    registerServerErrors("zh-TW", errors["zh-TW"]);
    registerServerErrors("ja", errors.ja);
  };
}

/**
 * Register Rin's cross-plugin shared server error dictionaries.
 * Individual built-in blog plugins register their own public & error dictionaries.
 */
export const registerBlogPublicI18n: () => void = createServerErrorRegistrar({
  en: enErrors,
  "zh-CN": zhCNErrors,
  "zh-TW": zhTWErrors,
  ja: jaErrors,
});
