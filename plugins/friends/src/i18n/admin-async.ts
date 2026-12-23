import { createAdminLocaleLoader } from "@openrin/blog-core/i18n/admin-async";
import type { TranslationSections } from "@openrin/i18n/async";
import type {} from "./index.ts";

export const loadFriendsAdminLocale: (locale: string) => Promise<TranslationSections> =
  createAdminLocaleLoader({
    "zh-TW": () => import("./dictionaries/zh-TW/admin.ts").then((m) => m.friendsAdmin),
    en: () => import("./dictionaries/en/admin.ts").then((m) => m.friendsAdmin),
    ja: () => import("./dictionaries/ja/admin.ts").then((m) => m.friendsAdmin),
    "zh-CN": () => import("./dictionaries/zh-CN/admin.ts").then((m) => m.friendsAdmin),
  });
