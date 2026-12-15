import { describe, expect, test } from "bun:test";
import { createTranslator } from "@rin/i18n";
import { renderHtmlDocument, resolveThemeSettings, type ThemeSiteViewModel } from "@rin/theme-sdk";
import { themeShiue } from "../index.ts";
import { themeShiueSettingsSchema } from "../settings.ts";

function createTestSite(): ThemeSiteViewModel {
  return {
    siteName: "Shiue",
    siteDescription: "Masonry theme",
    siteAvatar: "",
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
    themeSettings: resolveThemeSettings(themeShiueSettingsSchema, {}),
    t: createTranslator("en"),
  };
}

describe("@rin/theme-shiue settings", () => {
  test("provides authentic OXeu/shiue defaults and validates overrides cleanly", () => {
    const defaults = resolveThemeSettings(themeShiueSettingsSchema, {});
    expect(defaults.accentColor).toBe("#d61c59");
    expect(defaults.maxColumns).toBe("4");
    expect(defaults.enableMasonry).toBe(true);
    expect(defaults.footerSince).toBe("2020");
    expect(defaults.articleLicense).toBe("CC BY-NC-SA 4.0");

    const overridden = resolveThemeSettings(themeShiueSettingsSchema, {
      accentColor: "not-a-color",
      maxColumns: "3",
      enableMasonry: false,
      footerSince: "2022",
    });
    expect(overridden.accentColor).toBe("#d61c59");
    expect(overridden.maxColumns).toBe("3");
    expect(overridden.enableMasonry).toBe(false);
    expect(overridden.footerSince).toBe("2022");
  });

  test("renders Home and Entry via Hono JSX with unescaped masonry script and slots", async () => {
    const site = createTestSite();
    const render = { origin: "https://rin.example", pathname: "/" };

    const homeHtml = await renderHtmlDocument(
      themeShiue.pages.Home({
        model: { site, entries: [], total: 0, page: 1, pageSize: 10 },
        slots: { headerActions: <span data-slot="header-actions" /> },
        render,
      }),
    );
    expect(homeHtml.startsWith("<!doctype html>")).toBe(true);
    expect(homeHtml).toContain("data-shiue-masonry");
    expect(homeHtml).toContain("ResizeObserver");

    const entryHtml = await renderHtmlDocument(
      themeShiue.pages.Entry({
        model: {
          site,
          entry: {
            id: 1,
            slug: "shiue-post",
            type: "post",
            status: "published",
            pinned: false,
            locale: "en",
            requestedLocale: "en",
            isFallbackLocale: false,
            availableLocales: ["en"],
            title: "Shiue Post",
            summary: "Summary",
            renderedHtml: "<p>Shiue body</p>",
            contentMd: "Shiue body",
            renderVersion: 1,
            renderMode: "browser-full",
            listed: true,
            toc: [],
            features: { hasCode: false, hasMath: false, hasMermaid: false, hasImages: false },
            readingTimeMinutes: 2,
            aiSummary: null,
            coverImage: null,
            tags: [],
            author: { id: 1, username: "xeu", displayName: "Xeu", avatarUrl: null },
            publishedAt: "2026-12-15T00:00:00Z",
            updatedAt: "2026-12-15T00:00:00Z",
          },
          stats: { entryId: 1, pv: 9, uv: 4 },
          comments: [],
        },
        slots: {
          entryMeta: <span data-slot="meta">9 views</span>,
          afterContent: <section data-slot="after">Comments</section>,
        },
        render: { origin: "https://rin.example", pathname: "/post/shiue-post" },
      }),
    );
    expect(entryHtml).toContain("<p>Shiue body</p>");
    expect(entryHtml).toContain('data-slot="meta"');
    expect(entryHtml).toContain('data-slot="after"');
  });
});
