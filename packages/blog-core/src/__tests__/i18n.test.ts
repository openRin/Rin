import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import type { SupportedLocale } from "@openrin/contracts/lite";
import { type I18nKey, type ServerErrorKey, translateServerError } from "@openrin/i18n";
import { loadTranslator } from "@openrin/i18n/async";
import { AI_SUMMARY_CONFIG_SCHEMA } from "../../../../plugins/ai-summary/src/config.ts";
import { registerAnalyticsI18n } from "../../../../plugins/analytics/src/i18n/index.ts";
import { registerAnalyticsInsightsI18n } from "../../../../plugins/analytics-insights/src/i18n/index.ts";
import { registerCategoriesI18n } from "../../../../plugins/categories/src/i18n/index.ts";
import { registerCommentsI18n } from "../../../../plugins/comments/src/i18n/index.ts";
import { registerEntriesI18n } from "../../../../plugins/entries/src/i18n/index.ts";
import { registerFriendsI18n } from "../../../../plugins/friends/src/i18n/index.ts";
import { friendsLinksResourceSpec } from "../../../../plugins/friends/src/server/resource-schema.ts";
import { registerImporterI18n } from "../../../../plugins/importer/src/i18n/index.ts";
import { registerMediaI18n } from "../../../../plugins/media/src/i18n/index.ts";
import { registerMomentsI18n } from "../../../../plugins/moments/src/i18n/index.ts";
import { registerR2MirrorI18n } from "../../../../plugins/r2-mirror/src/i18n/index.ts";
import { registerRevisionsI18n } from "../../../../plugins/revisions/src/i18n/index.ts";
import { registerSearchI18n } from "../../../../plugins/search/src/i18n/index.ts";
import { registerTagsI18n } from "../../../../plugins/tags/src/i18n/index.ts";
import { themeClassicSettingsSchema } from "../../../theme-classic/src/settings.ts";
import { createAdminLocaleLoader, loadBlogAdminLocale } from "../i18n/admin-async.ts";
import { blogTranslations as enTranslations } from "../i18n/dictionaries/en.ts";
import { blogTranslations as jaTranslations } from "../i18n/dictionaries/ja.ts";
import { blogTranslations as zhCNTranslations } from "../i18n/dictionaries/zh-CN.ts";
import { blogTranslations as zhTWTranslations } from "../i18n/dictionaries/zh-TW.ts";
import { blogServerErrors as enErrors } from "../i18n/errors/en.ts";
import { blogServerErrors as jaErrors } from "../i18n/errors/ja.ts";
import { blogServerErrors as zhCNErrors } from "../i18n/errors/zh-CN.ts";
import { blogServerErrors as zhTWErrors } from "../i18n/errors/zh-TW.ts";
import { createPluginI18nRegistrar, registerBlogI18n } from "../i18n/index.ts";
import { createServerErrorRegistrar, registerBlogPublicI18n } from "../i18n/public.ts";

const LOCALES: readonly SupportedLocale[] = ["zh-CN", "zh-TW", "en", "ja"];
const REPO_ROOT = resolve(import.meta.dir, "../../../..");

function flattenDictionary(
  sections: Readonly<Record<string, Readonly<Record<string, string>>>>,
): string[] {
  const keys: string[] = [];
  for (const [section, entries] of Object.entries(sections)) {
    for (const item of Object.keys(entries)) {
      keys.push(`${section}.${item}`);
    }
  }
  return keys.sort();
}

function walkSourceFiles(dir: string, out: string[] = []): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (["node_modules", "dist", ".rin", ".git", "__tests__"].includes(entry)) continue;
    const fullPath = join(dir, entry);
    if (statSync(fullPath).isDirectory()) {
      walkSourceFiles(fullPath, out);
    } else if (
      /\.(ts|tsx|vue)$/.test(entry) &&
      !entry.endsWith(".test.ts") &&
      !entry.endsWith(".test.tsx")
    ) {
      out.push(fullPath);
    }
  }
  return out;
}

function extractStaticTranslationKeys(files: string[]): Map<string, string[]> {
  const usages = new Map<string, string[]>();
  const patterns = [
    /\b(?:site\.|s\.|ctx\.|i18n\.)?t\(\s*["']([a-zA-Z0-9_-]+\.[a-zA-Z0-9_.-]+)["']/g,
    /\b(?:labelKey|titleKey|descriptionKey|placeholderKey|emptyKey|subtitleKey|confirmKey)\s*:\s*["']([a-zA-Z0-9_-]+\.[a-zA-Z0-9_.-]+)["']/g,
  ];
  for (const file of files) {
    const content = readFileSync(file, "utf8");
    for (const pattern of patterns) {
      pattern.lastIndex = 0;
      for (const match of content.matchAll(pattern)) {
        const key = match[1];
        if (!key) continue;
        const list = usages.get(key) ?? [];
        list.push(file);
        usages.set(key, list);
      }
    }
  }
  return usages;
}

function extractStaticServerErrorKeys(files: string[]): Set<string> {
  const keys = new Set<string>();
  const pattern =
    /(?:new AppError\([^,]+,\s*\d+,\s*|validateJson\([^,]+,\s*|parseIdParam\([^,]+,\s*[^,]+,\s*|validationErrorResponse\([^,]+,\s*)["']([a-zA-Z0-9_-]+\.[a-zA-Z0-9_.-]+)["']/g;
  for (const file of files) {
    const content = readFileSync(file, "utf8");
    for (const match of content.matchAll(pattern)) {
      if (match[1]) keys.add(match[1]);
    }
  }
  return keys;
}

function registerAllBlogPluginI18n(): void {
  registerBlogI18n();
  registerEntriesI18n();
  registerTagsI18n();
  registerCategoriesI18n();
  registerCommentsI18n();
  registerFriendsI18n();
  registerMomentsI18n();
  registerSearchI18n();
  registerMediaI18n();
  registerAnalyticsI18n();
  registerAnalyticsInsightsI18n();
  registerImporterI18n();
  registerR2MirrorI18n();
  registerRevisionsI18n();
}

describe("blog-core & co-located plugin i18n", () => {
  test("blog-core keeps only shared adminThemes.name_classic and 4 cross-plugin server errors (no hardcoded plugin names or name_shiue)", () => {
    const sections = Object.keys(enTranslations).sort();
    expect(sections).toEqual(["adminThemes"]);
    expect(Object.keys(enTranslations.adminThemes)).toEqual(["name_classic"]);
    expect(Object.keys(enErrors).sort()).toEqual([
      "common.error",
      "entries.notFound",
      "entries.publishedNotFound",
      "media.fileSizeRange",
    ]);
  });

  test("all 4 locales in blog-core dictionaries and server errors have identical key parity", () => {
    const byLocale = {
      "zh-CN": flattenDictionary(zhCNTranslations),
      "zh-TW": flattenDictionary(zhTWTranslations),
      en: flattenDictionary(enTranslations),
      ja: flattenDictionary(jaTranslations),
    };
    const baseline = byLocale["zh-CN"];
    expect(byLocale["zh-TW"]).toEqual(baseline);
    expect(byLocale.en).toEqual(baseline);
    expect(byLocale.ja).toEqual(baseline);

    const errBaseline = Object.keys(zhCNErrors).sort();
    expect(Object.keys(zhTWErrors).sort()).toEqual(errBaseline);
    expect(Object.keys(enErrors).sort()).toEqual(errBaseline);
    expect(Object.keys(jaErrors).sort()).toEqual(errBaseline);
  });

  test("all built-in plugin manifests declare localized names for zh-CN, zh-TW, and ja", () => {
    const pluginsDir = join(REPO_ROOT, "plugins");
    const manifestDirs = readdirSync(pluginsDir).filter((name) =>
      statSync(join(pluginsDir, name)).isDirectory(),
    );
    expect(manifestDirs.length).toBeGreaterThanOrEqual(14);
    for (const dir of manifestDirs) {
      const raw = JSON.parse(readFileSync(join(pluginsDir, dir, "rin.plugin.json"), "utf8")) as {
        name?: string;
        i18n?: Record<string, { name?: string }>;
      };
      expect(raw.name?.trim().length ?? 0).toBeGreaterThan(0);
      for (const loc of ["zh-CN", "zh-TW", "ja"] as const) {
        expect(raw.i18n?.[loc]?.name?.trim().length ?? 0).toBeGreaterThan(0);
      }
    }
  });

  test("registerBlogPublicI18n and loadBlogAdminLocale register shared errors and lazy admin themes cleanly", async () => {
    registerBlogPublicI18n();
    for (const locale of LOCALES) {
      expect(translateServerError(locale, "entries.notFound")).not.toBe("entries.notFound");
      expect(translateServerError(locale, "media.fileSizeRange")).not.toBe("media.fileSizeRange");
      const loaded = await loadBlogAdminLocale(locale);
      expect(loaded).not.toHaveProperty("adminModules");
      expect(loaded).toHaveProperty("adminThemes");
      const t = await loadTranslator(locale);
      expect(t("adminThemes.name_classic" as I18nKey)).not.toBe("adminThemes.name_classic");
    }
  });

  test("every static translation key across Rin packages and plugins resolves in all 4 locales", async () => {
    registerAllBlogPluginI18n();
    const files = [
      ...walkSourceFiles(join(REPO_ROOT, "packages")),
      ...walkSourceFiles(join(REPO_ROOT, "plugins")),
    ];
    const allKeys = [...extractStaticTranslationKeys(files).keys()].sort();
    expect(allKeys).toContain("adminSettings.entriesReadingSection");
    expect(allKeys).toContain("comments.turnstileRequired");

    for (const locale of LOCALES) {
      const t = await loadTranslator(locale);
      const missing = allKeys.filter((key) => t(key as I18nKey) === key);
      expect(missing).toEqual([]);
    }
  });

  test("every static server error key across Rin plugins resolves in all 4 locales", () => {
    registerAllBlogPluginI18n();
    const files = walkSourceFiles(join(REPO_ROOT, "plugins"));
    const errorKeys = [...extractStaticServerErrorKeys(files)].sort();
    expect(errorKeys).toContain("media.uploadFailed");
    expect(errorKeys).toContain("importer.invalidArchive");
    expect(errorKeys).toContain("common.insufficientPermissions");

    for (const locale of LOCALES) {
      const missing = errorKeys.filter(
        (key) => translateServerError(locale, key as ServerErrorKey) === key,
      );
      expect(missing).toEqual([]);
    }
  });

  test("declarative theme, plugin config, and resource schemas provide complete 4-locale i18n", () => {
    const EXTRA_LOCALES = ["zh-CN", "zh-TW", "ja"] as const;

    for (const field of themeClassicSettingsSchema) {
      expect(field.label.trim().length).toBeGreaterThan(0);
      expect(field.description?.trim().length ?? 0).toBeGreaterThan(0);
      for (const locale of EXTRA_LOCALES) {
        expect(field.i18n?.[locale]?.label?.trim().length ?? 0).toBeGreaterThan(0);
        expect(field.i18n?.[locale]?.description?.trim().length ?? 0).toBeGreaterThan(0);
      }
      if ("options" in field) {
        for (const opt of field.options) {
          expect(opt.label.trim().length).toBeGreaterThan(0);
          for (const locale of EXTRA_LOCALES) {
            expect(opt.i18n?.[locale]?.trim().length ?? 0).toBeGreaterThan(0);
          }
        }
      }
    }

    for (const field of AI_SUMMARY_CONFIG_SCHEMA) {
      expect(field.label.trim().length).toBeGreaterThan(0);
      expect(field.description?.trim().length ?? 0).toBeGreaterThan(0);
      for (const locale of EXTRA_LOCALES) {
        expect(field.i18n?.[locale]?.label?.trim().length ?? 0).toBeGreaterThan(0);
        expect(field.i18n?.[locale]?.description?.trim().length ?? 0).toBeGreaterThan(0);
      }
    }

    for (const locale of LOCALES) {
      expect(friendsLinksResourceSpec.i18n?.[locale]?.trim().length ?? 0).toBeGreaterThan(0);
    }
    for (const col of friendsLinksResourceSpec.columns) {
      for (const locale of LOCALES) {
        expect(col.i18n?.[locale]?.trim().length ?? 0).toBeGreaterThan(0);
      }
      if (col.badgeLabels) {
        for (const labelMap of Object.values(col.badgeLabels)) {
          expect(typeof labelMap).toBe("object");
          if (typeof labelMap === "object") {
            for (const locale of LOCALES) {
              expect(labelMap[locale]?.trim().length ?? 0).toBeGreaterThan(0);
            }
          }
        }
      }
    }
    for (const filter of friendsLinksResourceSpec.filters ?? []) {
      for (const locale of LOCALES) {
        expect(filter.i18n?.[locale]?.trim().length ?? 0).toBeGreaterThan(0);
      }
      for (const opt of filter.options) {
        for (const locale of LOCALES) {
          expect(opt.i18n?.[locale]?.trim().length ?? 0).toBeGreaterThan(0);
        }
      }
    }
    for (const field of friendsLinksResourceSpec.form?.fields ?? []) {
      for (const locale of EXTRA_LOCALES) {
        expect(field.i18n?.[locale]?.label?.trim().length ?? 0).toBeGreaterThan(0);
      }
      if ("options" in field) {
        for (const opt of field.options) {
          for (const locale of LOCALES) {
            expect(opt.i18n?.[locale]?.trim().length ?? 0).toBeGreaterThan(0);
          }
        }
      }
    }
    for (const action of friendsLinksResourceSpec.actions ?? []) {
      for (const locale of LOCALES) {
        expect(action.i18n?.[locale]?.trim().length ?? 0).toBeGreaterThan(0);
      }
    }
  });

  test("createServerErrorRegistrar registers all 4 locales once only (idempotent)", () => {
    const key = "l3Test.serverErrorOnce" as ServerErrorKey;
    const en: Record<string, string> = { [key]: "en-v1" };
    const zhCN: Record<string, string> = { [key]: "zh-CN-v1" };
    const zhTW: Record<string, string> = { [key]: "zh-TW-v1" };
    const ja: Record<string, string> = { [key]: "ja-v1" };

    const register = createServerErrorRegistrar({
      en,
      "zh-CN": zhCN,
      "zh-TW": zhTW,
      ja,
    });

    register();
    en[key] = "en-v2";
    zhCN[key] = "zh-CN-v2";
    zhTW[key] = "zh-TW-v2";
    ja[key] = "ja-v2";
    register();

    expect(translateServerError("en", key)).toBe("en-v1");
    expect(translateServerError("zh-CN", key)).toBe("zh-CN-v1");
    expect(translateServerError("zh-TW", key)).toBe("zh-TW-v1");
    expect(translateServerError("ja", key)).toBe("ja-v1");
  });

  test("createAdminLocaleLoader dispatches exact locales and falls back unknown locales to zh-CN", async () => {
    const calls: string[] = [];
    const loader = createAdminLocaleLoader({
      "zh-CN": async () => {
        calls.push("zh-CN");
        return { l3Test: { label: "cn" } };
      },
      "zh-TW": async () => {
        calls.push("zh-TW");
        return { l3Test: { label: "tw" } };
      },
      en: async () => {
        calls.push("en");
        return { l3Test: { label: "en" } };
      },
      ja: async () => {
        calls.push("ja");
        return { l3Test: { label: "ja" } };
      },
    });

    expect(await loader("zh-TW")).toEqual({ l3Test: { label: "tw" } });
    expect(await loader("en")).toEqual({ l3Test: { label: "en" } });
    expect(await loader("ja")).toEqual({ l3Test: { label: "ja" } });
    expect(await loader("zh-CN")).toEqual({ l3Test: { label: "cn" } });
    expect(await loader("fr")).toEqual({ l3Test: { label: "cn" } });
    expect(await loader("")).toEqual({ l3Test: { label: "cn" } });
    expect(await loader("__proto__")).toEqual({ l3Test: { label: "cn" } });
    expect(await loader("constructor")).toEqual({ l3Test: { label: "cn" } });
    expect(calls).toEqual(["zh-TW", "en", "ja", "zh-CN", "zh-CN", "zh-CN", "zh-CN", "zh-CN"]);
  });

  test("createPluginI18nRegistrar registers public/admin/errors once only across all plugin shapes", async () => {
    const pubKey = "l3TestPub.once" as I18nKey;
    const admKey = "l3TestAdm.once" as I18nKey;
    const errKey = "l3Test.pluginErrorOnce" as ServerErrorKey;

    const pubEn = { l3TestPub: { once: "pub-en-v1" } };
    const pubZhCN = { l3TestPub: { once: "pub-cn-v1" } };
    const pubZhTW = { l3TestPub: { once: "pub-tw-v1" } };
    const pubJa = { l3TestPub: { once: "pub-ja-v1" } };

    const admEn = { l3TestAdm: { once: "adm-en-v1" } };
    const admZhCN = { l3TestAdm: { once: "adm-cn-v1" } };
    const admZhTW = { l3TestAdm: { once: "adm-tw-v1" } };
    const admJa = { l3TestAdm: { once: "adm-ja-v1" } };

    const errEn = { [errKey]: "err-en-v1" };
    const errZhCN = { [errKey]: "err-cn-v1" };
    const errZhTW = { [errKey]: "err-tw-v1" };
    const errJa = { [errKey]: "err-ja-v1" };

    const registerAll = createPluginI18nRegistrar({
      public: { en: pubEn, "zh-CN": pubZhCN, "zh-TW": pubZhTW, ja: pubJa },
      admin: { en: admEn, "zh-CN": admZhCN, "zh-TW": admZhTW, ja: admJa },
      errors: { en: errEn, "zh-CN": errZhCN, "zh-TW": errZhTW, ja: errJa },
    });

    registerAll();
    pubEn.l3TestPub.once = "pub-en-v2";
    admZhCN.l3TestAdm.once = "adm-cn-v2";
    errJa[errKey] = "err-ja-v2";
    registerAll();

    const tEn = await loadTranslator("en");
    const tZhCN = await loadTranslator("zh-CN");
    expect(tEn(pubKey)).toBe("pub-en-v1");
    expect(tZhCN(admKey)).toBe("adm-cn-v1");
    expect(translateServerError("ja", errKey)).toBe("err-ja-v1");

    // Partial shape (public-only) works cleanly
    const pubOnlyKey = "l3TestPubOnly.item" as I18nKey;
    const registerPubOnly = createPluginI18nRegistrar({
      public: {
        en: { l3TestPubOnly: { item: "ok-en" } },
        "zh-CN": { l3TestPubOnly: { item: "ok-cn" } },
        "zh-TW": { l3TestPubOnly: { item: "ok-tw" } },
        ja: { l3TestPubOnly: { item: "ok-ja" } },
      },
    });
    registerPubOnly();
    expect(tEn(pubOnlyKey)).toBe("ok-en");
    expect(tZhCN(pubOnlyKey)).toBe("ok-cn");
  });
});
