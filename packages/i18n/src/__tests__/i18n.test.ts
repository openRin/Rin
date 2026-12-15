import { describe, expect, test } from "bun:test";
import { SUPPORTED_LOCALES } from "@openrin/contracts";
import {
  buildLocalizedPath,
  createTranslator,
  DICTIONARIES,
  normalizeLocaleTag,
  resolveLocaleFromPath,
} from "../index.ts";

describe("@openrin/i18n", () => {
  test("all dictionaries share identical top-level and nested keys", () => {
    const baseKeys = Object.keys(DICTIONARIES["zh-CN"]);
    for (const locale of SUPPORTED_LOCALES) {
      const dict = DICTIONARIES[locale];
      expect(Object.keys(dict)).toEqual(baseKeys);
      for (const section of baseKeys) {
        const expectedSectionKeys = Object.keys(
          DICTIONARIES["zh-CN"][section as keyof (typeof DICTIONARIES)["zh-CN"]],
        );
        const actualSectionKeys = Object.keys(dict[section as keyof typeof dict]);
        expect(actualSectionKeys).toEqual(expectedSectionKeys);
      }
    }
  });

  test("translator formats parameters cleanly", () => {
    const t = createTranslator("en");
    expect(t("entry.readingTime", { minutes: 4 })).toBe("4 min read");
    expect(t("entry.untranslatedNotice", { requested: "ja", resolved: "en" })).toContain("ja");
  });

  test("resolveLocaleFromPath handles prefix-except-default and case-insensitive segments", () => {
    const enabled = ["zh-CN", "en", "ja"] as const;
    expect(resolveLocaleFromPath("/post/hello", enabled, "zh-CN")).toEqual({
      locale: "zh-CN",
      strippedPath: "/post/hello",
      hasPrefix: false,
      isDefault: true,
    });

    expect(resolveLocaleFromPath("/en/post/hello", enabled, "zh-CN")).toEqual({
      locale: "en",
      strippedPath: "/post/hello",
      hasPrefix: true,
      isDefault: false,
    });

    expect(resolveLocaleFromPath("/en", enabled, "zh-CN")).toEqual({
      locale: "en",
      strippedPath: "/",
      hasPrefix: true,
      isDefault: false,
    });

    expect(resolveLocaleFromPath("/zh-cn/post/hello", enabled, "en")).toEqual({
      locale: "zh-CN",
      strippedPath: "/post/hello",
      hasPrefix: true,
      isDefault: false,
    });
  });

  test("disabled locale prefix is treated as normal path in default locale", () => {
    const res = resolveLocaleFromPath("/ja/post/hello", ["zh-CN", "en"], "zh-CN");
    expect(res.locale).toBe("zh-CN");
    expect(res.hasPrefix).toBe(false);
    expect(res.strippedPath).toBe("/ja/post/hello");
  });

  test("buildLocalizedPath builds clean default paths and prefixed secondary paths", () => {
    expect(buildLocalizedPath("/", "zh-CN", "zh-CN")).toBe("/");
    expect(buildLocalizedPath("/post/hello", "zh-CN", "zh-CN")).toBe("/post/hello");
    expect(buildLocalizedPath("/", "en", "zh-CN")).toBe("/en/");
    expect(buildLocalizedPath("/post/hello", "en", "zh-CN")).toBe("/en/post/hello");
    expect(buildLocalizedPath("/post/hello", "zh-TW", "en")).toBe("/zh-tw/post/hello");
    expect(normalizeLocaleTag("zh-tw")).toBe("zh-TW");
  });
});
