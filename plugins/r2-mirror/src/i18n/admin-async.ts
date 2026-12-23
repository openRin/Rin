import { createAdminLocaleLoader } from "@openrin/blog-core/i18n/admin-async";
import type { TranslationSections } from "@openrin/i18n/async";
import type {} from "./index.ts";

export const loadR2MirrorAdminLocale: (locale: string) => Promise<TranslationSections> =
  createAdminLocaleLoader({
    "zh-TW": () => import("./dictionaries/zh-TW.ts").then((m) => m.r2MirrorAdmin),
    en: () => import("./dictionaries/en.ts").then((m) => m.r2MirrorAdmin),
    ja: () => import("./dictionaries/ja.ts").then((m) => m.r2MirrorAdmin),
    "zh-CN": () => import("./dictionaries/zh-CN.ts").then((m) => m.r2MirrorAdmin),
  });
