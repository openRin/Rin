import { describe, expect, test } from "bun:test";
import type { PublicSiteConfig, ThemeMetadata, ThemeSettingsSchema } from "@rin/contracts";
import { createTranslator } from "@rin/i18n";
import {
  buildThemeLocaleLinks,
  buildThemeNavItems,
  resolveActiveTheme,
  resolveThemeSettings,
} from "../index.ts";

describe("@rin/theme-sdk", () => {
  test("resolveActiveTheme matches ID or falls back safely to first registered theme", () => {
    const themes: ThemeMetadata[] = [
      {
        id: "classic",
        name: "Classic",
        version: "1.0.0",
        description: "Classic",
        settingsSchema: [],
      },
      { id: "shiue", name: "Shiue", version: "1.0.0", description: "Masonry", settingsSchema: [] },
    ];

    expect(resolveActiveTheme(themes, "shiue").id).toBe("shiue");
    expect(resolveActiveTheme(themes, "missing").id).toBe("classic");
  });

  test("resolveThemeSettings applies schema defaults and validates select/number/boolean overrides", () => {
    const schema: ThemeSettingsSchema = [
      { key: "accentColor", label: "Accent", type: "color", defaultValue: "#18181b" },
      {
        key: "width",
        label: "Width",
        type: "select",
        defaultValue: "prose",
        options: [
          { label: "Prose", value: "prose" },
          { label: "Wide", value: "wide" },
        ],
      },
      { key: "showReadingTime", label: "Reading Time", type: "boolean", defaultValue: true },
    ];

    const resolved = resolveThemeSettings(schema, {
      accentColor: "#fc466b",
      width: "invalid-option",
      showReadingTime: false,
    });

    expect(resolved).toEqual({
      accentColor: "#fc466b",
      width: "prose",
      showReadingTime: false,
    });

    const sanitized = resolveThemeSettings(schema, {
      accentColor: "#111; } body { background: red",
    });
    expect(sanitized.accentColor).toBe("#18181b");
  });

  test("buildThemeNavItems omits disabled modules and respects localized paths", () => {
    const site: PublicSiteConfig = {
      initialized: true,
      siteName: "Rin",
      siteDescription: "Desc",
      siteAvatar: "",
      activeThemeId: "classic",
      themeSettings: {},
      i18n: {
        defaultLocale: "zh-CN",
        enabledLocales: ["zh-CN", "en"],
        showUntranslatedInList: false,
      },
      modules: {
        comments: true,
        search: true,
        moments: false,
        friends: true,
        analytics: true,
        "ai-summary": false,
        importer: true,
      },
      cacheEpoch: 1,
      pageSize: 10,
    };

    const nav = buildThemeNavItems(site, "en", "/friends", createTranslator("en"));
    expect(nav.some((n) => n.href.includes("/moments"))).toBe(false);
    expect(nav.find((n) => n.href === "/en/friends")?.active).toBe(true);

    const links = buildThemeLocaleLinks(site, "en", "/friends");
    expect(links.find((l) => l.locale === "zh-CN")?.href).toBe("/friends");
    expect(links.find((l) => l.locale === "en")?.href).toBe("/en/friends");
  });
});
