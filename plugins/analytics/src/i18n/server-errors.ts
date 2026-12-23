import { createServerErrorRegistrar } from "@openrin/blog-core/i18n/public";
import { analyticsServerErrors as enErrors } from "./errors/en.ts";
import { analyticsServerErrors as jaErrors } from "./errors/ja.ts";
import { analyticsServerErrors as zhCNErrors } from "./errors/zh-CN.ts";
import { analyticsServerErrors as zhTWErrors } from "./errors/zh-TW.ts";
import type {} from "./index.ts";

export const registerAnalyticsServerErrors: () => void = createServerErrorRegistrar({
  en: enErrors,
  "zh-CN": zhCNErrors,
  "zh-TW": zhTWErrors,
  ja: jaErrors,
});
