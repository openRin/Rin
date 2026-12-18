import { registerServerErrors } from "@openrin/i18n/errors";
import { mediaServerErrors as enErrors } from "./errors/en.ts";
import { mediaServerErrors as jaErrors } from "./errors/ja.ts";
import { mediaServerErrors as zhCNErrors } from "./errors/zh-CN.ts";
import { mediaServerErrors as zhTWErrors } from "./errors/zh-TW.ts";
import type {} from "./index.ts";

let registered = false;

export function registerMediaServerErrors(): void {
  if (registered) return;
  registered = true;
  registerServerErrors("en", enErrors);
  registerServerErrors("zh-CN", zhCNErrors);
  registerServerErrors("zh-TW", zhTWErrors);
  registerServerErrors("ja", jaErrors);
}
