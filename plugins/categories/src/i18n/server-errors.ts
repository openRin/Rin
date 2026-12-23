import { createServerErrorRegistrar } from "@openrin/blog-core/i18n/public";
import { categoriesServerErrors as enErrors } from "./errors/en.ts";
import { categoriesServerErrors as jaErrors } from "./errors/ja.ts";
import { categoriesServerErrors as zhCNErrors } from "./errors/zh-CN.ts";
import { categoriesServerErrors as zhTWErrors } from "./errors/zh-TW.ts";
import type {} from "./index.ts";

export const registerCategoriesServerErrors: () => void = createServerErrorRegistrar({
  en: enErrors,
  "zh-CN": zhCNErrors,
  "zh-TW": zhTWErrors,
  ja: jaErrors,
});
