import { createServerErrorRegistrar } from "@openrin/blog-core/i18n/public";
import { revisionsServerErrors as enErrors } from "./errors/en.ts";
import { revisionsServerErrors as jaErrors } from "./errors/ja.ts";
import { revisionsServerErrors as zhCNErrors } from "./errors/zh-CN.ts";
import { revisionsServerErrors as zhTWErrors } from "./errors/zh-TW.ts";
import type {} from "./index.ts";

export const registerRevisionsServerErrors: () => void = createServerErrorRegistrar({
  en: enErrors,
  "zh-CN": zhCNErrors,
  "zh-TW": zhTWErrors,
  ja: jaErrors,
});
