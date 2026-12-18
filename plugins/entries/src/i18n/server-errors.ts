import { registerServerErrors } from "@openrin/i18n/errors";
import { entriesServerErrors as enErrors } from "./errors/en.ts";
import { entriesServerErrors as jaErrors } from "./errors/ja.ts";
import { entriesServerErrors as zhCNErrors } from "./errors/zh-CN.ts";
import { entriesServerErrors as zhTWErrors } from "./errors/zh-TW.ts";
import type {} from "./index.ts";

let registered = false;

export function registerEntriesServerErrors(): void {
  if (registered) return;
  registered = true;
  registerServerErrors("en", enErrors);
  registerServerErrors("zh-CN", zhCNErrors);
  registerServerErrors("zh-TW", zhTWErrors);
  registerServerErrors("ja", jaErrors);
}
