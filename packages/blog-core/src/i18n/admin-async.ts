import type { SupportedLocale } from "@openrin/contracts/lite";
import { registerTranslations, type TranslationSections } from "@openrin/i18n/async";
import type {} from "./index.ts";

const pendingByLocale = new Map<SupportedLocale, Promise<TranslationSections>>();

export type AdminLocaleLoaders = Record<
  "zh-CN" | "zh-TW" | "en" | "ja",
  () => Promise<TranslationSections>
>;

function normalizeAdminLocale(raw: string): SupportedLocale {
  if (raw === "en" || raw === "ja" || raw === "zh-CN" || raw === "zh-TW") {
    return raw;
  }
  return "zh-CN";
}

/**
 * Create a lazy admin locale loader that dispatches to static dynamic-import
 * thunks and defaults unknown locales to `"zh-CN"`.
 */
export function createAdminLocaleLoader(
  loaders: AdminLocaleLoaders,
): (locale: string) => Promise<TranslationSections> {
  return (locale: string) => loaders[normalizeAdminLocale(locale)]();
}

const importBlogAdminLocale = createAdminLocaleLoader({
  "zh-TW": () => import("./dictionaries/zh-TW.ts").then((m) => m.blogTranslations),
  en: () => import("./dictionaries/en.ts").then((m) => m.blogTranslations),
  ja: () => import("./dictionaries/ja.ts").then((m) => m.blogTranslations),
  "zh-CN": () => import("./dictionaries/zh-CN.ts").then((m) => m.blogTranslations),
});

/**
 * Dynamically load and register Rin's shared blog admin dictionaries
 * (`adminModules.mod_*` and `adminThemes.*`) for the requested locale.
 * Compatible with both direct calls and `admin.addLocaleLoader(loadBlogAdminLocale)`.
 */
export function loadBlogAdminLocale(
  locale: SupportedLocale | string,
): Promise<TranslationSections> {
  const normalized = normalizeAdminLocale(locale);
  const existing = pendingByLocale.get(normalized);
  if (existing) return existing;

  const task = importBlogAdminLocale(normalized)
    .then((sections) => {
      registerTranslations(normalized, sections);
      return sections;
    })
    .catch((err) => {
      pendingByLocale.delete(normalized);
      throw err;
    });

  pendingByLocale.set(normalized, task);
  return task;
}
