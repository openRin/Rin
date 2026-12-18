import { registerServerErrors } from "@openrin/i18n/errors";
import { commentsServerErrors as enErrors } from "./errors/en.ts";
import { commentsServerErrors as jaErrors } from "./errors/ja.ts";
import { commentsServerErrors as zhCNErrors } from "./errors/zh-CN.ts";
import { commentsServerErrors as zhTWErrors } from "./errors/zh-TW.ts";
import type {} from "./index.ts";

let registered = false;

export function registerCommentsServerErrors(): void {
  if (registered) return;
  registered = true;
  registerServerErrors("en", enErrors);
  registerServerErrors("zh-CN", zhCNErrors);
  registerServerErrors("zh-TW", zhTWErrors);
  registerServerErrors("ja", jaErrors);
}
