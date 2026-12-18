import { registerServerErrors } from "@openrin/i18n/errors";
import { momentsServerErrors as enErrors } from "./errors/en.ts";
import { momentsServerErrors as jaErrors } from "./errors/ja.ts";
import { momentsServerErrors as zhCNErrors } from "./errors/zh-CN.ts";
import { momentsServerErrors as zhTWErrors } from "./errors/zh-TW.ts";
import type {} from "./index.ts";

let registered = false;

export function registerMomentsServerErrors(): void {
  if (registered) return;
  registered = true;
  registerServerErrors("en", enErrors);
  registerServerErrors("zh-CN", zhCNErrors);
  registerServerErrors("zh-TW", zhTWErrors);
  registerServerErrors("ja", jaErrors);
}
