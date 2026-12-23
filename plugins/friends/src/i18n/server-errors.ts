import { createServerErrorRegistrar } from "@openrin/blog-core/i18n/public";
import { friendsServerErrors as enErrors } from "./errors/en.ts";
import { friendsServerErrors as jaErrors } from "./errors/ja.ts";
import { friendsServerErrors as zhCNErrors } from "./errors/zh-CN.ts";
import { friendsServerErrors as zhTWErrors } from "./errors/zh-TW.ts";
import type {} from "./index.ts";

export const registerFriendsServerErrors: () => void = createServerErrorRegistrar({
  en: enErrors,
  "zh-CN": zhCNErrors,
  "zh-TW": zhTWErrors,
  ja: jaErrors,
});
