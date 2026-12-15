import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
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

describe("@rin/theme-shiue settings and UI alignment", () => {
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

  test("renders Home, Entry, and Friends aligned 1:1 with reference shiue", async () => {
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
    expect(homeHtml).toContain('<h1 class="shiue-page-heading">Articles</h1>');
    expect(homeHtml).not.toContain("Masonry theme</p>");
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
    expect(entryHtml.match(/CC BY-NC-SA 4\.0/g)).toHaveLength(1);

    const friendsHtml = await renderHtmlDocument(
      themeShiue.pages.Friends({
        model: { site, friends: [] },
        slots: { friendApply: <span data-slot="apply-btn" /> },
        render: { origin: "https://rin.example", pathname: "/friends" },
      }),
    );
    expect(friendsHtml).not.toContain("shiue-main--feed");
    expect(friendsHtml).toContain("shiue-page-heading--split");
    expect(friendsHtml).not.toContain("shiue-friend-notice");

    const noticeFriendsHtml = await renderHtmlDocument(
      themeShiue.pages.Friends({
        model: { site, friends: [], noticeHtml: "<p>Add my link first.</p>" },
        slots: { friendApply: <span data-slot="apply-btn" /> },
        render: { origin: "https://rin.example", pathname: "/friends" },
      }),
    );
    expect(noticeFriendsHtml).toContain("shiue-friend-notice");
    expect(noticeFriendsHtml).toContain("<p>Add my link first.</p>");

    const searchHtml = await renderHtmlDocument(
      themeShiue.pages.Search({
        model: { site, initialQuery: "" },
        slots: { searchIsland: <div data-slot="search-island" /> },
        render: { origin: "https://rin.example", pathname: "/search" },
      }),
    );
    expect(searchHtml).toContain('<h1 class="sr-only">Search</h1>');
    expect(searchHtml).not.toContain("shiue-page-heading");

    const faviconSite = {
      ...site,
      siteFavicon: "/blob/favicon.png",
      footerHtml: '<p><a href="/privacy">Privacy</a></p>',
    };
    const faviconHtml = await renderHtmlDocument(
      themeShiue.pages.Home({
        model: { site: faviconSite, entries: [], total: 0, page: 1, pageSize: 10 },
        slots: {},
        render: { origin: "https://rin.example", pathname: "/" },
      }),
    );
    expect(faviconHtml).toContain('<link rel="icon" href="/blob/favicon.png" type="image/png"/>');
    expect(faviconHtml).toContain(
      '<div class="shiue-footer-custom"><p><a href="/privacy">Privacy</a></p></div>',
    );
  });

  test("shiue.less preserves Cantarell font-face and monochrome dark button tokens", () => {
    const css = readFileSync(resolve(import.meta.dir, "../styles/shiue.less"), "utf8");
    expect(css).toContain("font-family: Cantarell");
    expect(css).toContain('url("/fonts/cantarell-latin-400.woff2")');
    expect(css).toContain("--shiue-button-fill: #222222");
    expect(css).not.toContain("--shiue-button-fill: #fafafa");
  });
});
