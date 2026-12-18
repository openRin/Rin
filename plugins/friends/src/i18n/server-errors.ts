import { registerServerErrors } from "@openrin/i18n/errors";
import { friendsServerErrors as enErrors } from "./errors/en.ts";
import { friendsServerErrors as jaErrors } from "./errors/ja.ts";
import { friendsServerErrors as zhCNErrors } from "./errors/zh-CN.ts";
import { friendsServerErrors as zhTWErrors } from "./errors/zh-TW.ts";
import type {} from "./index.ts";

let registered = false;

export function registerFriendsServerErrors(): void {
  if (registered) return;
  registered = true;
  registerServerErrors("en", enErrors);
  registerServerErrors("zh-CN", zhCNErrors);
  registerServerErrors("zh-TW", zhTWErrors);
  registerServerErrors("ja", jaErrors);
}
