import { registerServerErrors } from "@openrin/i18n/errors";
import { analyticsServerErrors as enErrors } from "./errors/en.ts";
import { analyticsServerErrors as jaErrors } from "./errors/ja.ts";
import { analyticsServerErrors as zhCNErrors } from "./errors/zh-CN.ts";
import { analyticsServerErrors as zhTWErrors } from "./errors/zh-TW.ts";
import type {} from "./index.ts";

let registered = false;

export function registerAnalyticsServerErrors(): void {
  if (registered) return;
  registered = true;
  registerServerErrors("en", enErrors);
  registerServerErrors("zh-CN", zhCNErrors);
  registerServerErrors("zh-TW", zhTWErrors);
  registerServerErrors("ja", jaErrors);
}
