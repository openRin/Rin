import { createAdminLocaleLoader } from "@openrin/blog-core/i18n/admin-async";
import type { TranslationSections } from "@openrin/i18n/async";
import type {} from "./index.ts";

export const loadImporterAdminLocale: (locale: string) => Promise<TranslationSections> =
  createAdminLocaleLoader({
    "zh-TW": () => import("./dictionaries/zh-TW.ts").then((m) => m.importerAdmin),
    en: () => import("./dictionaries/en.ts").then((m) => m.importerAdmin),
    ja: () => import("./dictionaries/ja.ts").then((m) => m.importerAdmin),
    "zh-CN": () => import("./dictionaries/zh-CN.ts").then((m) => m.importerAdmin),
  });
