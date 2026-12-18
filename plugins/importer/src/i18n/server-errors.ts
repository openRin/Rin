import { registerServerErrors } from "@openrin/i18n/errors";
import { importerServerErrors as enErrors } from "./errors/en.ts";
import { importerServerErrors as jaErrors } from "./errors/ja.ts";
import { importerServerErrors as zhCNErrors } from "./errors/zh-CN.ts";
import { importerServerErrors as zhTWErrors } from "./errors/zh-TW.ts";
import type {} from "./index.ts";

let registered = false;

export function registerImporterServerErrors(): void {
  if (registered) return;
  registered = true;
  registerServerErrors("en", enErrors);
  registerServerErrors("zh-CN", zhCNErrors);
  registerServerErrors("zh-TW", zhTWErrors);
  registerServerErrors("ja", jaErrors);
}
