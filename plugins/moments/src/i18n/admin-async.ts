import { createAdminLocaleLoader } from "@openrin/blog-core/i18n/admin-async";
import type { TranslationSections } from "@openrin/i18n/async";
import type {} from "./index.ts";

export const loadMomentsAdminLocale: (locale: string) => Promise<TranslationSections> =
  createAdminLocaleLoader({
    "zh-TW": () => import("./dictionaries/zh-TW/admin.ts").then((m) => m.momentsAdmin),
    en: () => import("./dictionaries/en/admin.ts").then((m) => m.momentsAdmin),
    ja: () => import("./dictionaries/ja/admin.ts").then((m) => m.momentsAdmin),
    "zh-CN": () => import("./dictionaries/zh-CN/admin.ts").then((m) => m.momentsAdmin),
  });
