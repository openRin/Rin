import { registerServerErrors } from "@openrin/i18n/errors";
import { categoriesServerErrors as enErrors } from "./errors/en.ts";
import { categoriesServerErrors as jaErrors } from "./errors/ja.ts";
import { categoriesServerErrors as zhCNErrors } from "./errors/zh-CN.ts";
import { categoriesServerErrors as zhTWErrors } from "./errors/zh-TW.ts";
import type {} from "./index.ts";

let registered = false;

export function registerCategoriesServerErrors(): void {
  if (registered) return;
  registered = true;
  registerServerErrors("en", enErrors);
  registerServerErrors("zh-CN", zhCNErrors);
  registerServerErrors("zh-TW", zhTWErrors);
  registerServerErrors("ja", jaErrors);
}
