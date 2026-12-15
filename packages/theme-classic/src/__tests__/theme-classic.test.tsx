import { describe, expect, test } from "bun:test";
import { createTranslator } from "@rin/i18n";
import { renderHtmlDocument, resolveThemeSettings, type ThemeSiteViewModel } from "@rin/theme-sdk";
import { themeClassic } from "../index.ts";
import { themeClassicSettingsSchema } from "../settings.ts";
import { resolveClassicPalette } from "../theme-color.ts";

function createTestSite(): ThemeSiteViewModel {
  return {
    siteName: "Rin Classic",
    siteDescription: "A fast blog",
    siteAvatar: "/avatar.png",
    initialized: true,
    embeddedAdminEnabled: true,
    locale: "en",
    defaultLocale: "en",
    enabledLocales: ["en"],
    localeLinks: [{ locale: "en", label: "English", href: "/", active: true }],
    navItems: [{ label: "Home", href: "/", active: true }],
    modules: {
      comments: true,
      search: true,
      moments: true,
      friends: true,
      analytics: true,
      "ai-summary": true,
      importer: false,
    },
    themeSettings: resolveThemeSettings(themeClassicSettingsSchema, {}),
    t: createTranslator("en"),
  };
}

describe("@rin/theme-classic settings and palette", () => {
  test("provides authentic Rin Classic defaults and validates overrides cleanly", () => {
    const defaults = resolveThemeSettings(themeClassicSettingsSchema, {});
    expect(defaults.accentColor).toBe("#fc466b");
    expect(defaults.headerLayout).toBe("classic");
    expect(defaults.feedLayout).toBe("list");
    expect(defaults.feedCardVariant).toBe("default");

    const overridden = resolveThemeSettings(themeClassicSettingsSchema, {
      accentColor: "#336699",
      headerLayout: "compact",
      feedLayout: "masonry",
      feedCardVariant: "editorial",
    });
    expect(overridden.accentColor).toBe("#336699");
    expect(overridden.headerLayout).toBe("compact");
    expect(overridden.feedLayout).toBe("masonry");
    expect(overridden.feedCardVariant).toBe("editorial");

    const invalid = resolveThemeSettings(themeClassicSettingsSchema, {
      accentColor: "not-a-color",
      headerLayout: "unknown",
      feedCardVariant: "bad",
    });
    expect(invalid.accentColor).toBe("#fc466b");
    expect(invalid.headerLayout).toBe("classic");
    expect(invalid.feedCardVariant).toBe("default");
  });

  test("resolves palette RGB and darkened hover/active shades safely", () => {
    const defaultPalette = resolveClassicPalette(undefined);
    expect(defaultPalette).toEqual({
      theme: "#fc466b",
      themeRgb: "252 70 107",
      hover: "#b0314b",
      active: "#972a40",
    });

    const invalidPalette = resolveClassicPalette("red; } body { display: none");
    expect(invalidPalette.theme).toBe("#fc466b");

    const customPalette = resolveClassicPalette("#646464");
    expect(customPalette.themeRgb).toBe("100 100 100");
    expect(customPalette.hover).toBe("#464646");
    expect(customPalette.active).toBe("#3c3c3c");
  });

  test("renders Home and Entry via Hono JSX with doctype, unescaped inline scripts, and slots", async () => {
    const site = createTestSite();
    const render = { origin: "https://rin.example", pathname: "/" };

    const homeHtml = await renderHtmlDocument(
      themeClassic.pages.Home({
        model: { site, entries: [], total: 0, page: 1, pageSize: 10 },
        slots: { headerActions: <span data-slot="header-actions" /> },
        render,
      }),
    );
    expect(homeHtml.startsWith("<!doctype html>")).toBe(true);
    expect(homeHtml).toContain('href="https://rin.example/"');
    expect(homeHtml).toContain('data-slot="header-actions"');
    expect(homeHtml).toContain('pref === "dark" || (pref === "auto" && window.matchMedia');

    const entryHtml = await renderHtmlDocument(
      themeClassic.pages.Entry({
        model: {
          site,
          entry: {
            id: 1,
            slug: "hello",
            type: "post",
            status: "published",
            pinned: false,
            locale: "en",
            requestedLocale: "en",
            isFallbackLocale: false,
            availableLocales: ["en"],
            title: "Hello <World>",
            summary: "Summary",
            renderedHtml: "<p>Trusted <strong>body</strong></p>",
            contentMd: "Trusted **body**",
            renderVersion: 1,
            renderMode: "browser-full",
            listed: true,
            toc: [],
            features: { hasCode: false, hasMath: false, hasMermaid: false, hasImages: false },
            readingTimeMinutes: 1,
            aiSummary: null,
            coverImage: null,
            tags: [],
            author: { id: 1, username: "xeu", displayName: "Xeu", avatarUrl: null },
            publishedAt: "2026-12-15T00:00:00Z",
            updatedAt: "2026-12-15T00:00:00Z",
          },
          stats: { entryId: 1, pv: 5, uv: 3 },
          comments: [],
        },
        slots: {
          entryMeta: <span data-slot="meta">5 views</span>,
          afterContent: <section data-slot="after">Comments</section>,
        },
        render: { origin: "https://rin.example", pathname: "/post/hello" },
      }),
    );
    expect(entryHtml).toContain("Hello &lt;World&gt;");
    expect(entryHtml).toContain("<p>Trusted <strong>body</strong></p>");
    expect(entryHtml).toContain('data-slot="meta"');
    expect(entryHtml).toContain('data-slot="after"');
  });
});
