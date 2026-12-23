import { createServerErrorRegistrar } from "@openrin/blog-core/i18n/public";
import { mediaServerErrors as enErrors } from "./errors/en.ts";
import { mediaServerErrors as jaErrors } from "./errors/ja.ts";
import { mediaServerErrors as zhCNErrors } from "./errors/zh-CN.ts";
import { mediaServerErrors as zhTWErrors } from "./errors/zh-TW.ts";
import type {} from "./index.ts";

export const registerMediaServerErrors: () => void = createServerErrorRegistrar({
  en: enErrors,
  "zh-CN": zhCNErrors,
  "zh-TW": zhTWErrors,
  ja: jaErrors,
});
