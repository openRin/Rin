import { createServerErrorRegistrar } from "@openrin/blog-core/i18n/public";
import { momentsServerErrors as enErrors } from "./errors/en.ts";
import { momentsServerErrors as jaErrors } from "./errors/ja.ts";
import { momentsServerErrors as zhCNErrors } from "./errors/zh-CN.ts";
import { momentsServerErrors as zhTWErrors } from "./errors/zh-TW.ts";
import type {} from "./index.ts";

export const registerMomentsServerErrors: () => void = createServerErrorRegistrar({
  en: enErrors,
  "zh-CN": zhCNErrors,
  "zh-TW": zhTWErrors,
  ja: jaErrors,
});
