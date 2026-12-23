import { createServerErrorRegistrar } from "@openrin/blog-core/i18n/public";
import { commentsServerErrors as enErrors } from "./errors/en.ts";
import { commentsServerErrors as jaErrors } from "./errors/ja.ts";
import { commentsServerErrors as zhCNErrors } from "./errors/zh-CN.ts";
import { commentsServerErrors as zhTWErrors } from "./errors/zh-TW.ts";
import type {} from "./index.ts";

export const registerCommentsServerErrors: () => void = createServerErrorRegistrar({
  en: enErrors,
  "zh-CN": zhCNErrors,
  "zh-TW": zhTWErrors,
  ja: jaErrors,
});
