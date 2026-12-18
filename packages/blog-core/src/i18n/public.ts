import { registerServerErrors } from "@openrin/i18n/errors";
import { blogServerErrors as enErrors } from "./errors/en.ts";
import { blogServerErrors as jaErrors } from "./errors/ja.ts";
import { blogServerErrors as zhCNErrors } from "./errors/zh-CN.ts";
import { blogServerErrors as zhTWErrors } from "./errors/zh-TW.ts";
import type {} from "./index.ts";

let registered = false;

/**
 * Register Rin's cross-plugin shared server error dictionaries.
 * Individual built-in blog plugins register their own public & error dictionaries.
 */
export function registerBlogPublicI18n(): void {
  if (registered) return;
  registered = true;

  registerServerErrors("en", enErrors);
  registerServerErrors("zh-CN", zhCNErrors);
  registerServerErrors("zh-TW", zhTWErrors);
  registerServerErrors("ja", jaErrors);
}
