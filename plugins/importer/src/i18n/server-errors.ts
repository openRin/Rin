import { createServerErrorRegistrar } from "@openrin/blog-core/i18n/public";
import { importerServerErrors as enErrors } from "./errors/en.ts";
import { importerServerErrors as jaErrors } from "./errors/ja.ts";
import { importerServerErrors as zhCNErrors } from "./errors/zh-CN.ts";
import { importerServerErrors as zhTWErrors } from "./errors/zh-TW.ts";
import type {} from "./index.ts";

export const registerImporterServerErrors: () => void = createServerErrorRegistrar({
  en: enErrors,
  "zh-CN": zhCNErrors,
  "zh-TW": zhTWErrors,
  ja: jaErrors,
});
