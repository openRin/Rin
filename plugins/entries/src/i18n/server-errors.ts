import { createServerErrorRegistrar } from "@openrin/blog-core/i18n/public";
import { entriesServerErrors as enErrors } from "./errors/en.ts";
import { entriesServerErrors as jaErrors } from "./errors/ja.ts";
import { entriesServerErrors as zhCNErrors } from "./errors/zh-CN.ts";
import { entriesServerErrors as zhTWErrors } from "./errors/zh-TW.ts";
import type {} from "./index.ts";

export const registerEntriesServerErrors: () => void = createServerErrorRegistrar({
  en: enErrors,
  "zh-CN": zhCNErrors,
  "zh-TW": zhTWErrors,
  ja: jaErrors,
});
