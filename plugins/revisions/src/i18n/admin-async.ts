import { createAdminLocaleLoader } from "@openrin/blog-core/i18n/admin-async";
import type { TranslationSections } from "@openrin/i18n/async";
import type {} from "./index.ts";

export const loadRevisionsAdminLocale: (locale: string) => Promise<TranslationSections> =
  createAdminLocaleLoader({
    "zh-TW": () => import("./dictionaries/zh-TW.ts").then((m) => m.revisionsAdmin),
    en: () => import("./dictionaries/en.ts").then((m) => m.revisionsAdmin),
    ja: () => import("./dictionaries/ja.ts").then((m) => m.revisionsAdmin),
    "zh-CN": () => import("./dictionaries/zh-CN.ts").then((m) => m.revisionsAdmin),
  });
