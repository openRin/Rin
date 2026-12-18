import { registerServerErrors } from "@openrin/i18n/errors";
import { revisionsServerErrors as enErrors } from "./errors/en.ts";
import { revisionsServerErrors as jaErrors } from "./errors/ja.ts";
import { revisionsServerErrors as zhCNErrors } from "./errors/zh-CN.ts";
import { revisionsServerErrors as zhTWErrors } from "./errors/zh-TW.ts";
import type {} from "./index.ts";

let registered = false;

export function registerRevisionsServerErrors(): void {
  if (registered) return;
  registered = true;
  registerServerErrors("en", enErrors);
  registerServerErrors("zh-CN", zhCNErrors);
  registerServerErrors("zh-TW", zhTWErrors);
  registerServerErrors("ja", jaErrors);
}
