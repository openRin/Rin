import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import type { SupportedLocale } from "@openrin/contracts/lite";
import { type I18nKey, type ServerErrorKey, translateServerError } from "@openrin/i18n";
import { loadTranslator } from "@openrin/i18n/async";
import { loadBlogAdminLocale } from "../i18n/admin-async.ts";
import { loadBlogPublicTranslator } from "../i18n/async.ts";
import { blogTranslations as enTranslations } from "../i18n/dictionaries/en/index.ts";
import { blogTranslations as jaTranslations } from "../i18n/dictionaries/ja/index.ts";
import { blogTranslations as zhCNTranslations } from "../i18n/dictionaries/zh-CN/index.ts";
import { blogTranslations as zhTWTranslations } from "../i18n/dictionaries/zh-TW/index.ts";
import { blogServerErrors as enErrors } from "../i18n/errors/en.ts";
import { blogServerErrors as jaErrors } from "../i18n/errors/ja.ts";
import { blogServerErrors as zhCNErrors } from "../i18n/errors/zh-CN.ts";
import { blogServerErrors as zhTWErrors } from "../i18n/errors/zh-TW.ts";
import { registerBlogI18n } from "../i18n/index.ts";
import { registerBlogPublicI18n } from "../i18n/public.ts";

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

describe("blog-core i18n", () => {
  test("loadBlogPublicTranslator resolves friends.applyToggle and all client island keys without registerBlogI18n", async () => {
    const pluginFiles = walkSourceFiles(join(REPO_ROOT, "plugins"));
    const islandFiles = pluginFiles.filter((file) => file.includes("/island"));
    expect(islandFiles.length).toBeGreaterThanOrEqual(3);

    const islandKeys = [...extractStaticTranslationKeys(islandFiles).keys()].sort();
    expect(islandKeys).toContain("friends.applyToggle");
    expect(islandKeys).toContain("comments.submit");
    expect(islandKeys).toContain("search.typePost");
    expect(islandKeys).toContain("search.typePage");

    for (const locale of LOCALES) {
      const t = await loadBlogPublicTranslator(locale);
      const unresolved = islandKeys.filter((key) => t(key as I18nKey) === key);
      expect(unresolved).toEqual([]);
      expect(t("friends.applyToggle")).not.toBe("friends.applyToggle");
      expect(t("friends.applyToggle").length).toBeGreaterThan(0);
    }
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

  test("every static translation key across Rin packages and plugins resolves in all 4 locales", async () => {
    registerBlogI18n();
    const files = [
      ...walkSourceFiles(join(REPO_ROOT, "packages")),
      ...walkSourceFiles(join(REPO_ROOT, "plugins")),
    ];
    const allKeys = [...extractStaticTranslationKeys(files).keys()].sort();
    expect(allKeys).toContain("adminSettings.entriesReadingSection");

    for (const locale of LOCALES) {
      const t = await loadTranslator(locale);
      const missing = allKeys.filter((key) => t(key as I18nKey) === key);
      expect(missing).toEqual([]);
    }
  });

  test("every static server error key across Rin plugins resolves in all 4 locales", () => {
    registerBlogI18n();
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

  test("registerBlogPublicI18n and loadBlogAdminLocale register public errors and lazy admin dictionaries cleanly", async () => {
    registerBlogPublicI18n();
    for (const locale of LOCALES) {
      expect(translateServerError(locale, "media.uploadFailed")).not.toBe("media.uploadFailed");
      await loadBlogAdminLocale(locale);
      const t = await loadTranslator(locale);
      expect(t("adminSettings.entriesReadingSection")).not.toBe(
        "adminSettings.entriesReadingSection",
      );
      expect(t("entry.publishedOn")).not.toBe("entry.publishedOn");
    }
  });
});
