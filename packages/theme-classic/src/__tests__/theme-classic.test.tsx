import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ThemeSettingValues } from "@openrin/contracts/lite";
import { createTranslator, registerTranslations } from "@openrin/i18n";
import { renderHtmlDocument } from "@openrin/jsx";
import {
  buildThemeNavItems,
  resolveThemeSettings,
  type ThemeSiteViewModel,
} from "@openrin/theme-sdk";
import type { ExtendedNavItem } from "../components/ClassicNav.tsx";
import { buildTocTree } from "../components/ClassicToc.tsx";
import { isLongCoverlessSummary } from "../components/FeedCard.tsx";
import { themeClassic } from "../index.ts";
import { BODY_ENHANCE_SCRIPT, HEAD_THEME_SCRIPT } from "../scripts/enhance.ts";
import { NAV_OVERFLOW_SOURCE } from "../scripts/nav-overflow.ts";
import { themeClassicSettingsSchema } from "../settings.ts";
import { getContrastRatio, resolveClassicPalette } from "../theme-color.ts";

registerTranslations("en", {
  search: { title: "Search", subtitle: "Full-text search" },
  friends: {
    title: "Friends",
    subtitle: "Independent sites and creators",
    empty: "No friend links yet.",
  },
});

function createTestSite(overrides: ThemeSettingValues = {}): ThemeSiteViewModel {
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
      tags: true,
      comments: true,
      search: true,
      moments: true,
      friends: true,
      analytics: true,
      "analytics-insights": true,
      "ai-summary": true,
      importer: false,
      notifications: true,
      mcp: true,
    },
    themeSettings: resolveThemeSettings(themeClassicSettingsSchema, overrides),
    t: createTranslator("en"),
  };
}

describe("@openrin/theme-classic settings and palette", () => {
  test("provides authentic Rin Classic defaults and validates overrides cleanly", () => {
    const defaults = resolveThemeSettings(themeClassicSettingsSchema, {});
    expect(defaults.accentColor).toBe("#fc466b");
    expect(defaults.headerLayout).toBe("classic");
    expect(defaults.headerBehavior).toBe("fixed");
    expect(defaults.feedLayout).toBe("list");
    expect(defaults.feedCardVariant).toBe("default");
    expect(defaults.showCoverInList).toBe(true);
    expect("showCoverInEntry" in defaults).toBe(false);

    const overridden = resolveThemeSettings(themeClassicSettingsSchema, {
      accentColor: "#336699",
      headerLayout: "compact",
      headerBehavior: "reveal",
      feedLayout: "masonry",
      feedCardVariant: "editorial",
    });
    expect(overridden.accentColor).toBe("#336699");
    expect(overridden.headerLayout).toBe("compact");
    expect(overridden.headerBehavior).toBe("reveal");
    expect(overridden.feedLayout).toBe("masonry");
    expect(overridden.feedCardVariant).toBe("editorial");

    const invalid = resolveThemeSettings(themeClassicSettingsSchema, {
      accentColor: "not-a-color",
      headerLayout: "unknown",
      headerBehavior: "invalid",
      feedCardVariant: "bad",
    });
    expect(invalid.accentColor).toBe("#fc466b");
    expect(invalid.headerLayout).toBe("classic");
    expect(invalid.headerBehavior).toBe("fixed");
    expect(invalid.feedCardVariant).toBe("default");
  });

  test("resolves palette RGB, hover/active shades, and WCAG AA accessible tokens safely", () => {
    const defaultPalette = resolveClassicPalette(undefined);
    expect(defaultPalette).toEqual({
      theme: "#fc466b",
      themeRgb: "252 70 107",
      hover: "#b0314b",
      active: "#972a40",
      text: "#c81e51",
      solid: "#c81e51",
      solidForeground: "#ffffff",
      darkText: "#ff8aa3",
      darkSolid: "#ff7491",
      darkThemeRgb: "255 116 145",
      darkSolidForeground: "#171717",
      darkHover: "#ff8aa3",
      darkActive: "#ffa1b5",
    });
    expect(getContrastRatio(defaultPalette.text, "#ffffff")).toBeGreaterThanOrEqual(4.5);
    expect(getContrastRatio(defaultPalette.text, "#f5f5f5")).toBeGreaterThanOrEqual(4.5);
    expect(
      getContrastRatio(defaultPalette.solid, defaultPalette.solidForeground),
    ).toBeGreaterThanOrEqual(4.5);
    expect(getContrastRatio(defaultPalette.darkText, "#333333")).toBeGreaterThanOrEqual(4.5);
    expect(
      getContrastRatio(defaultPalette.darkSolid, defaultPalette.darkSolidForeground),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      getContrastRatio(defaultPalette.darkHover, defaultPalette.darkSolidForeground),
    ).toBeGreaterThanOrEqual(4.5);

    const invalidPalette = resolveClassicPalette("red; } body { display: none");
    expect(invalidPalette.theme).toBe("#fc466b");

    const customPalette = resolveClassicPalette("#646464");
    expect(customPalette.themeRgb).toBe("100 100 100");
    expect(customPalette.hover).toBe("#464646");
    expect(customPalette.active).toBe("#3c3c3c");
    expect(getContrastRatio(customPalette.text, "#ffffff")).toBeGreaterThanOrEqual(4.5);
    expect(getContrastRatio(customPalette.darkText, "#333333")).toBeGreaterThanOrEqual(4.5);

    // Extreme bright custom accent stays readable in both light and dark modes
    const brightPalette = resolveClassicPalette("#fbbf24");
    expect(getContrastRatio(brightPalette.text, "#ffffff")).toBeGreaterThanOrEqual(4.5);
    expect(
      getContrastRatio(brightPalette.solid, brightPalette.solidForeground),
    ).toBeGreaterThanOrEqual(4.5);
    expect(getContrastRatio(brightPalette.darkText, "#333333")).toBeGreaterThanOrEqual(4.5);
  });

  test("renders header variants (classic/compact, fixed/static/reveal) and Home/Entry accurately", async () => {
    const site = createTestSite();
    const render = { origin: "https://rin.example", pathname: "/" };

    const homeHtml = await renderHtmlDocument(
      themeClassic.pages.Home!({
        model: { site, entries: [], total: 0, page: 1, pageSize: 10 },
        slots: { headerActions: <span data-slot="header-actions" /> },
        render,
      }),
    );
    expect(homeHtml.startsWith("<!doctype html>")).toBe(true);
    expect(homeHtml).toContain('href="https://rin.example/"');
    expect(homeHtml).toContain('data-slot="header-actions"');
    expect(homeHtml).toContain('data-behavior="fixed"');
    expect(homeHtml).toContain('class="classic-desktop-bar"');
    expect(homeHtml).toContain('pref === "dark" || (pref === "auto" && window.matchMedia');

    const compactSite = createTestSite({ headerLayout: "compact", headerBehavior: "reveal" });
    const compactHtml = await renderHtmlDocument(
      themeClassic.pages.Home!({
        model: { site: compactSite, entries: [], total: 0, page: 1, pageSize: 10 },
        slots: {},
        render,
      }),
    );
    expect(compactHtml).toContain('data-behavior="reveal"');
    expect(compactHtml).toContain('class="classic-header-glow"');
    expect(compactHtml).toContain('class="classic-compact-desktop"');
    expect(compactHtml).not.toContain('class="classic-brand-desc"');

    const compactWithDescSite = createTestSite({
      headerLayout: "compact",
      showCompactDescription: true,
    });
    const compactWithDescHtml = await renderHtmlDocument(
      themeClassic.pages.Home!({
        model: { site: compactWithDescSite, entries: [], total: 0, page: 1, pageSize: 10 },
        slots: {},
        render,
      }),
    );
    expect(compactWithDescHtml).toContain('class="classic-brand-desc"');
    expect(compactWithDescHtml).toContain(compactWithDescSite.siteDescription);

    const editorialSite = createTestSite({ feedLayout: "masonry", feedCardVariant: "editorial" });
    const editorialHtml = await renderHtmlDocument(
      themeClassic.pages.Home!({
        model: {
          site: editorialSite,
          entries: [
            {
              id: 1,
              slug: "editorial-post",
              type: "post",
              status: "published",
              pinned: true,
              listed: true,
              coverImage: "/cover.jpg",
              publishedAt: "2026-12-15T00:00:00Z",
              updatedAt: "2026-12-15T00:00:00Z",
              author: { id: 1, username: "xeu", displayName: "Xeu", avatarUrl: null },
              tags: [{ id: 1, slug: "tech", name: "Tech" }],
              locale: "en",
              requestedLocale: "en",
              isFallbackLocale: false,
              availableLocales: ["en"],
              title: "Editorial Title",
              summary: "Editorial Summary",
              aiSummary: null,
              readingTimeMinutes: 3,
            },
          ],
          total: 1,
          page: 1,
          pageSize: 10,
        },
        slots: {},
        render,
      }),
    );
    expect(editorialHtml).toContain('class="rin-grid classic-feed-grid"');
    expect(editorialHtml).not.toContain('class="rin-masonry"');
    expect(editorialHtml).toContain('class="classic-card is-editorial"');

    const entryHtml = await renderHtmlDocument(
      themeClassic.pages.Entry!({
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
            renderMode: "edge-fallback",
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
    expect(entryHtml).toContain("classic-entry-meta");
    expect(entryHtml).toContain('data-slot="meta"');
    expect(entryHtml).toContain('data-slot="after"');
  });

  function readClassicLessBundle(): string {
    const stylesDir = resolve(import.meta.dir, "../styles");
    const entry = readFileSync(resolve(stylesDir, "classic.less"), "utf8");
    return entry.replace(/@import\s+"\.\/([^"]+)";/g, (_, file: string) =>
      readFileSync(resolve(stylesDir, file), "utf8"),
    );
  }

  test("classic.less uses 3-track centered header grid and anvil animation", () => {
    const less = readClassicLessBundle();
    expect(less).toContain("grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr)");
    expect(less).toContain("@keyframes rinClassicAnvil");
    expect(less).toContain("system-ui");
    expect(less).not.toContain("/fonts/cantarell-latin-400.woff2");
  });

  test("Friends switches layout cleanly with/without noticeHtml and Search omits verbose header", async () => {
    const site = createTestSite();
    const render = { origin: "https://rin.example", pathname: "/friends" };

    const plainFriendsHtml = await renderHtmlDocument(
      themeClassic.pages.Friends!({
        model: { site, friends: [], noticeHtml: "" },
        slots: { friendApply: <span data-slot="apply-btn" /> },
        render,
      }),
    );
    expect(plainFriendsHtml).toContain('data-slot="apply-btn"');
    expect(plainFriendsHtml).not.toContain("classic-friend-notice-trigger");
    expect(plainFriendsHtml).not.toContain("classic-friend-notice-dialog");

    const noticeFriendsHtml = await renderHtmlDocument(
      themeClassic.pages.Friends!({
        model: {
          site,
          friends: [
            {
              id: 1,
              name: "Safe Friend",
              description: "HTTPS site",
              avatarUrl: "https://cdn.example/a.png",
              siteUrl: "https://safe.example",
              rssUrl: null,
              status: "approved",
              healthStatus: "healthy",
              lastCheckedAt: null,
              sortOrder: 0,
              createdAt: "2026-12-15T00:00:00Z",
            },
            {
              id: 2,
              name: "Unsafe Friend",
              description: "Bad scheme",
              avatarUrl: "https://cdn.example/b.png",
              siteUrl: "javascript:alert(1)",
              rssUrl: null,
              status: "approved",
              healthStatus: "healthy",
              lastCheckedAt: null,
              sortOrder: 1,
              createdAt: "2026-12-15T00:00:00Z",
            },
          ],
          noticeHtml: "<p>Mutual links only.</p>",
        },
        slots: { friendApply: <span data-slot="apply-btn" /> },
        render,
      }),
    );
    expect(noticeFriendsHtml).toContain("classic-friend-notice-trigger");
    expect(noticeFriendsHtml).toContain('data-classic-dialog-open="classic-friend-notice-dialog"');
    expect(noticeFriendsHtml).toContain('aria-haspopup="dialog"');
    expect(noticeFriendsHtml).toContain("<span>Guidelines</span>");
    expect(noticeFriendsHtml).not.toContain("Apply for friend link");
    expect(noticeFriendsHtml).toContain(
      '<dialog id="classic-friend-notice-dialog" class="classic-friend-notice-dialog"',
    );
    expect(noticeFriendsHtml).toContain("<p>Mutual links only.</p>");
    expect(noticeFriendsHtml).toContain('data-slot="apply-btn"');
    // Notice dialog trigger and apply button stay in top header toolbar, never below the friend list
    expect(noticeFriendsHtml.indexOf("classic-friend-notice-trigger")).toBeLessThan(
      noticeFriendsHtml.indexOf("Safe Friend"),
    );
    expect(BODY_ENHANCE_SCRIPT).toContain("data-classic-dialog-open");
    expect(BODY_ENHANCE_SCRIPT).toContain("showModal");
    expect(() => new Function(BODY_ENHANCE_SCRIPT)).not.toThrow();
    expect(noticeFriendsHtml).toContain('href="https://safe.example/"');
    expect(noticeFriendsHtml).not.toContain("javascript:alert(1)");
    expect(noticeFriendsHtml).toContain('<div class="classic-friend-card">');

    const searchHtml = await renderHtmlDocument(
      themeClassic.pages.Search!({
        model: { site, initialQuery: "" },
        slots: { searchIsland: <div data-slot="search-island" /> },
        render: { origin: "https://rin.example", pathname: "/search" },
      }),
    );
    expect(searchHtml).toContain('<h1 class="sr-only">Search</h1>');
    expect(searchHtml).not.toContain("classic-page-header");
    expect(searchHtml).toContain('data-slot="search-island"');

    const unsetFaviconHtml = await renderHtmlDocument(
      themeClassic.pages.Home!({
        model: { site: { ...site, siteFavicon: "" }, entries: [], total: 0, page: 1, pageSize: 10 },
        slots: {},
        render: { origin: "https://rin.example", pathname: "/" },
      }),
    );
    expect(unsetFaviconHtml).toContain('<link rel="icon" href="data:,"/>');
    expect(unsetFaviconHtml).not.toContain("/favicon.png");

    const faviconSite = {
      ...site,
      siteFavicon: "https://cdn.example/icon.webp",
      footerHtml: '<p><a href="/icp">ICP 123456</a></p>',
    };
    const faviconHtml = await renderHtmlDocument(
      themeClassic.pages.Home!({
        model: { site: faviconSite, entries: [], total: 0, page: 1, pageSize: 10 },
        slots: {},
        render: { origin: "https://rin.example", pathname: "/" },
      }),
    );
    expect(faviconHtml).toContain(
      '<link rel="icon" href="https://cdn.example/icon.webp" type="image/webp"/>',
    );
    expect(faviconHtml).toContain(
      '<link rel="apple-touch-icon" href="https://cdn.example/icon.webp"/>',
    );
    // Footer row must be a <div> (not <p>) so HTML5 does not auto-close <p> before <details>.
    expect(faviconHtml).toContain('<div class="rin-row"');
    expect(faviconHtml).not.toMatch(
      /<footer class="classic-footer[^>]*">[\s\S]*?<p class="rin-row"/,
    );
    expect(faviconHtml).toContain(
      '<div class="classic-footer-custom"><p><a href="/icp">ICP 123456</a></p></div>',
    );
  });

  test("respects showCoverInList theme setting", async () => {
    const render = { origin: "https://rin.example", pathname: "/" };
    const sampleEntry = {
      id: 1,
      slug: "cover-test",
      type: "post" as const,
      status: "published" as const,
      pinned: false,
      listed: true,
      coverImage: "https://rin.example/blob/cover.png",
      publishedAt: "2026-12-15T00:00:00.000Z",
      updatedAt: "2026-12-15T00:00:00.000Z",
      author: { id: 1, username: "admin", displayName: "Admin", avatarUrl: null },
      tags: [],
      locale: "en" as const,
      requestedLocale: "en" as const,
      isFallbackLocale: false,
      availableLocales: ["en" as const],
      title: "Cover Test",
      summary: "Summary",
      aiSummary: null,
      readingTimeMinutes: 1,
    };

    const shownSite = createTestSite({ showCoverInList: true });
    const hiddenSite = createTestSite({ showCoverInList: false });

    const homeShown = await renderHtmlDocument(
      themeClassic.pages.Home!({
        model: { site: shownSite, entries: [sampleEntry], total: 1, page: 1, pageSize: 10 },
        slots: {},
        render,
      }),
    );
    const homeHidden = await renderHtmlDocument(
      themeClassic.pages.Home!({
        model: { site: hiddenSite, entries: [sampleEntry], total: 1, page: 1, pageSize: 10 },
        slots: {},
        render,
      }),
    );
    expect(homeShown).toContain("classic-card-cover");
    expect(homeHidden).not.toContain("classic-card-cover");
  });

  test("adds is-svg-invert class for SVG siteAvatar unless invertSvgLogoInDark is false", async () => {
    const render = { origin: "https://rin.example", pathname: "/" };
    const svgSite = {
      ...createTestSite({ invertSvgLogoInDark: true }),
      siteAvatar: "/blob/uploads/logo.svg",
    };
    const svgHtml = await renderHtmlDocument(
      themeClassic.pages.Home!({
        model: { site: svgSite, entries: [], total: 0, page: 1, pageSize: 10 },
        slots: {},
        render,
      }),
    );
    expect(svgHtml).toContain("classic-brand-avatar");
    expect(svgHtml).toContain("is-svg-invert");

    const noInvertSite = {
      ...createTestSite({ invertSvgLogoInDark: false }),
      siteAvatar: "/blob/uploads/logo.svg",
    };
    const noInvertHtml = await renderHtmlDocument(
      themeClassic.pages.Home!({
        model: { site: noInvertSite, entries: [], total: 0, page: 1, pageSize: 10 },
        slots: {},
        render,
      }),
    );
    expect(noInvertHtml).not.toContain("is-svg-invert");
  });

  test("gates header admin entry on showAdminEntry, omits footer admin link and shortcut, and keeps flat always-expanded TOC", async () => {
    const render = { origin: "https://rin.example", pathname: "/" };
    const enabledAdminSite = createTestSite({ showAdminEntry: true });
    const enabledHomeHtml = await renderHtmlDocument(
      themeClassic.pages.Home!({
        model: { site: enabledAdminSite, entries: [], total: 0, page: 1, pageSize: 10 },
        slots: {},
        render,
      }),
    );
    const enabledHeader =
      enabledHomeHtml.match(/<header class="classic-header"[\s\S]*?<\/header>/)?.[0] ?? "";
    const enabledFooter =
      enabledHomeHtml.match(/<footer class="classic-footer[^"]*">[\s\S]*?<\/footer>/)?.[0] ?? "";
    expect(enabledHeader).toContain('href="/admin/"');
    expect(enabledFooter).not.toContain("data-classic-secret-admin");
    expect(enabledFooter).not.toContain("/admin/");
    expect(BODY_ENHANCE_SCRIPT).not.toContain("data-classic-secret-admin");

    const hiddenAdminSite = createTestSite({ showAdminEntry: false });
    const homeHtml = await renderHtmlDocument(
      themeClassic.pages.Home!({
        model: { site: hiddenAdminSite, entries: [], total: 0, page: 1, pageSize: 10 },
        slots: {},
        render,
      }),
    );
    expect(homeHtml).not.toContain('href="/admin/"');
    expect(homeHtml).not.toContain("data-classic-secret-admin");

    const entryHtml = await renderHtmlDocument(
      themeClassic.pages.Entry!({
        model: {
          site: hiddenAdminSite,
          entry: {
            id: 1,
            slug: "toc-post",
            type: "post",
            status: "published",
            pinned: false,
            listed: true,
            coverImage: null,
            publishedAt: "2026-12-15T00:00:00Z",
            updatedAt: "2026-12-15T00:00:00Z",
            author: { id: 1, username: "xeu", displayName: "Xeu", avatarUrl: null },
            tags: [],
            locale: "en",
            requestedLocale: "en",
            isFallbackLocale: false,
            availableLocales: ["en"],
            title: "TOC Post",
            summary: "",
            aiSummary: null,
            readingTimeMinutes: 2,
            contentMd: "## Parent\n### Child",
            renderedHtml: '<h2 id="parent">Parent</h2><h3 id="child">Child</h3>',
            toc: [
              { id: "parent", text: "Parent", depth: 2 },
              { id: "child", text: "Child", depth: 3 },
            ],
            features: { hasCode: false, hasMath: false, hasMermaid: false, hasImages: false },
            renderVersion: 2,
            renderMode: "edge-fallback",
          },
          stats: { entryId: 1, pv: 0, uv: 0 },
          comments: [],
        },
        slots: {},
        render,
      }),
    );
    expect(entryHtml).toContain('class="rin-toc-item"');
    expect(entryHtml).toContain('data-level="1"');
    expect(entryHtml).toContain('data-level="2"');
    expect(entryHtml).toContain('href="#child"');
    expect(entryHtml).not.toContain("rin-toc-toggle");
  });

  test("renders flat aligned L1-L6 TOC links without toggle buttons or left borders", async () => {
    const toc = [
      { id: "h1", text: "Chapter 1", depth: 1 },
      { id: "h2", text: "Section 1.1", depth: 2 },
      { id: "h3", text: "Sub 1.1.1", depth: 3 },
      { id: "h4", text: "Detail 1.1.1.1", depth: 4 },
      { id: "h5", text: "Note 1.1.1.1.1", depth: 5 },
      { id: "h6", text: "Fine 1.1.1.1.1.1", depth: 6 },
      { id: "h1-2", text: "Chapter 2", depth: 1 },
      { id: "h2-2", text: "Section 2.1", depth: 2 },
    ];
    const tree = buildTocTree(toc);
    expect(tree).toHaveLength(2);
    expect(tree[0]?.level).toBe(1);
    expect(tree[0]?.children[0]?.children[0]?.children[0]?.children[0]?.children[0]?.level).toBe(6);

    const site = createTestSite();
    const html = await renderHtmlDocument(
      themeClassic.pages.Entry!({
        model: {
          site,
          entry: {
            id: 2,
            slug: "deep-toc",
            type: "post",
            status: "published",
            pinned: false,
            listed: true,
            coverImage: null,
            publishedAt: "2026-12-15T00:00:00Z",
            updatedAt: "2026-12-15T00:00:00Z",
            author: { id: 1, username: "xeu", displayName: "Xeu", avatarUrl: null },
            tags: [],
            locale: "en",
            requestedLocale: "en",
            isFallbackLocale: false,
            availableLocales: ["en"],
            title: "Deep TOC",
            summary: "",
            aiSummary: null,
            readingTimeMinutes: 3,
            contentMd: "# Chapter 1",
            renderedHtml: '<h1 id="h1">Chapter 1</h1>',
            toc,
            features: { hasCode: false, hasMath: false, hasMermaid: false, hasImages: false },
            renderVersion: 2,
            renderMode: "edge-fallback",
          },
          stats: { entryId: 2, pv: 0, uv: 0 },
          comments: [],
        },
        slots: {},
        render: { origin: "https://rin.example", pathname: "/post/deep-toc" },
      }),
    );

    for (let level = 1; level <= 6; level += 1) {
      expect(html).toContain(`data-level="${level}"`);
    }
    const desktopSection = html.split('<aside class="classic-desktop-toc"')[1] ?? "";
    expect(desktopSection).toContain('data-rin-comments-toc-anchor=""');
    expect(desktopSection).toContain('data-rin-toc-list=""');
    expect(desktopSection).toContain('class="rin-toc-item"');
    expect(desktopSection).not.toContain("rin-toc-group");
    expect(desktopSection).not.toContain("rin-toc-toggle");
    expect(desktopSection).not.toContain("rin-toc-spacer-icon");

    const tocLess = readFileSync(new URL("../styles/_toc.less", import.meta.url), "utf-8");
    expect(tocLess).not.toContain("border-left");
    expect(tocLess).toContain("padding-left: 0.5rem;");
    expect(tocLess).toContain("padding-left: 1.25rem;");

    expect(() => new Function(HEAD_THEME_SCRIPT)).not.toThrow();
    expect(() => new Function(BODY_ENHANCE_SCRIPT)).not.toThrow();
  });

  test("renders centered 3-column pagination grid on first and last pages", async () => {
    const site = createTestSite();
    const render = { origin: "https://rin.example", pathname: "/" };
    const sampleEntry = {
      id: 1,
      slug: "hello-world",
      type: "post" as const,
      status: "published" as const,
      listed: true,
      author: { id: 1, username: "xeu", displayName: "Xeu", avatarUrl: null },
      locale: "en" as const,
      requestedLocale: "en" as const,
      isFallbackLocale: false,
      availableLocales: ["en" as const],
      title: "Hello World",
      summary: "Summary",
      aiSummary: null,
      coverImage: null,
      publishedAt: "2026-12-15T00:00:00Z",
      updatedAt: "2026-12-15T00:00:00Z",
      readingTimeMinutes: 1,
      pinned: false,
      tags: [],
    };

    const page1Html = await renderHtmlDocument(
      themeClassic.pages.Home!({
        model: { site, entries: [sampleEntry], total: 20, page: 1, pageSize: 10 },
        slots: {},
        render,
      }),
    );
    expect(page1Html).toContain('<nav class="classic-pagination" aria-label="Pagination">');
    expect(page1Html).not.toContain("classic-pagination-prev");
    expect(page1Html).toContain("classic-pagination-info");
    expect(page1Html).toContain("classic-pagination-next");

    const page2Html = await renderHtmlDocument(
      themeClassic.pages.Home!({
        model: { site, entries: [sampleEntry], total: 20, page: 2, pageSize: 10 },
        slots: {},
        render: { origin: "https://rin.example", pathname: "/page/2" },
      }),
    );
    expect(page2Html).toContain('<nav class="classic-pagination" aria-label="Pagination">');
    expect(page2Html).toContain("classic-pagination-prev");
    expect(page2Html).toContain("classic-pagination-info");
    expect(page2Html).not.toContain("classic-pagination-next");

    const classicLess = readClassicLessBundle();
    expect(classicLess).toMatch(
      /\.classic-pagination\s*\{[^}]*grid-template-columns:\s*1fr auto 1fr;/,
    );
    expect(classicLess).toMatch(/\.classic-pagination-info\s*\{[^}]*grid-column:\s*2;/);
  });

  test("renders target=_blank and rel=noopener noreferrer for external nav items", async () => {
    const site = {
      ...createTestSite(),
      navItems: [
        { label: "Home", href: "/", active: true },
        { label: "GitHub", href: "https://github.com/openRin/Rin", external: true },
      ],
    };
    const html = await renderHtmlDocument(
      themeClassic.Layout({
        site,
        render: { origin: "https://rin.example", pathname: "/" },
      }),
    );
    expect(html).toContain(
      'href="https://github.com/openRin/Rin" target="_blank" rel="noopener noreferrer"',
    );
    expect(html).not.toContain('href="/" target="_blank"');
  });

  test("renders balanced 2-column CSS grid, 16:9 covers, and crisp coverless/minimal cards without hollow spacers (#604)", async () => {
    const render = { origin: "https://rin.example", pathname: "/" };
    const baseEntry = {
      type: "post" as const,
      status: "published" as const,
      pinned: false,
      listed: true,
      publishedAt: "2026-12-15T00:00:00Z",
      updatedAt: "2026-12-16T00:00:00Z",
      author: { id: 1, username: "xeu", displayName: "Xeu", avatarUrl: null },
      locale: "en" as const,
      requestedLocale: "en" as const,
      isFallbackLocale: false,
      availableLocales: ["en" as const],
      aiSummary: null,
      readingTimeMinutes: 2,
    };

    const coveredEntry = {
      ...baseEntry,
      id: 1,
      slug: "with-cover",
      title: "Post With Cover",
      summary: "Short summary.",
      coverImage: "https://rin.example/cover.webp",
      tags: [
        { id: 1, slug: "t1", name: "Tag1" },
        { id: 2, slug: "t2", name: "Tag2" },
        { id: 3, slug: "t3", name: "Tag3" },
        { id: 4, slug: "t4", name: "Tag4" },
        { id: 5, slug: "t5", name: "Tag5" },
      ],
    };
    const coverlessEntry = {
      ...baseEntry,
      id: 2,
      slug: "hello-world",
      title: "Hello World",
      summary: "",
      coverImage: null,
      tags: [],
    };

    const gridSite = createTestSite({ feedLayout: "masonry", showCoverInList: true });
    const mixedHomeHtml = await renderHtmlDocument(
      themeClassic.pages.Home!({
        model: {
          site: gridSite,
          entries: [coveredEntry, coverlessEntry],
          total: 2,
          page: 1,
          pageSize: 10,
        },
        slots: {},
        render,
      }),
    );

    expect(mixedHomeHtml).toContain('class="rin-grid classic-feed-grid"');
    expect(mixedHomeHtml).not.toContain("rin-masonry");
    expect(mixedHomeHtml).toContain('class="classic-card"');
    expect(mixedHomeHtml).toContain('class="classic-card is-coverless"');
    expect(mixedHomeHtml).not.toContain("is-placeholder");
    expect(mixedHomeHtml).not.toContain("classic-card-summary is-empty");
    expect(mixedHomeHtml).not.toContain("classic-card-tags is-empty");
    expect(mixedHomeHtml).toContain("Tag4");
    expect(mixedHomeHtml).not.toContain("Tag5");

    const minimalHomeHtml = await renderHtmlDocument(
      themeClassic.pages.Home!({
        model: {
          site: gridSite,
          entries: [coverlessEntry],
          total: 1,
          page: 1,
          pageSize: 10,
        },
        slots: {},
        render,
      }),
    );
    expect(minimalHomeHtml).not.toContain("classic-card-cover");
    expect(minimalHomeHtml).not.toContain("is-placeholder");
    expect(minimalHomeHtml).not.toContain("classic-card-summary");
    expect(minimalHomeHtml).not.toContain("classic-card-tags");

    const tagDetailHtml = await renderHtmlDocument(
      themeClassic.pages.TagDetail!({
        model: {
          site: gridSite,
          tagName: "Tech",
          entries: [coveredEntry, coverlessEntry],
        },
        slots: {},
        render: { origin: "https://rin.example", pathname: "/tags/tech" },
      }),
    );
    expect(tagDetailHtml).toContain('class="rin-grid classic-feed-grid"');
    expect(tagDetailHtml).toContain('class="classic-card is-coverless"');
    expect(tagDetailHtml).not.toContain("is-placeholder");

    // Single-column list mode also renders crisp cards with zero empty spacers
    const listSite = createTestSite({ feedLayout: "list", showCoverInList: true });
    const singleColHomeHtml = await renderHtmlDocument(
      themeClassic.pages.Home!({
        model: {
          site: listSite,
          entries: [coveredEntry, coverlessEntry],
          total: 2,
          page: 1,
          pageSize: 10,
        },
        slots: {},
        render,
      }),
    );
    expect(singleColHomeHtml).not.toContain("classic-feed-grid");
    expect(singleColHomeHtml).not.toContain("is-placeholder");
    expect(singleColHomeHtml).not.toContain("classic-card-summary is-empty");
    expect(singleColHomeHtml).not.toContain("classic-card-tags is-empty");
    expect(singleColHomeHtml).toContain("classic-card-cover");
    expect(singleColHomeHtml).toContain("Short summary.");

    const classicLess = readClassicLessBundle();
    expect(classicLess).toContain("grid-template-columns: repeat(2, minmax(0, 1fr));");
    expect(classicLess).toContain("align-items: stretch;");
    expect(classicLess).toContain("aspect-ratio: 16 / 9;");
    expect(classicLess).toContain("-webkit-line-clamp: 2;");
    expect(classicLess).toContain("-webkit-line-clamp: 3;");
    expect(classicLess).toContain("-webkit-line-clamp: 9;");
    expect(classicLess).not.toContain("max-height: 20rem;");
    expect(classicLess).not.toContain("min-height: calc(1.35em * 2);");
    expect(classicLess).not.toContain("height: calc(1.65em * 3);");
    expect(classicLess).not.toContain("is-placeholder");
  });

  test("mobile menu keeps settings gear icon for /admin/ without duplicate text nav link (#605)", async () => {
    const render = { origin: "https://rin.example", pathname: "/" };

    for (const headerLayout of ["classic", "compact"] as const) {
      const site = createTestSite({ headerLayout, showAdminEntry: true });
      const html = await renderHtmlDocument(
        themeClassic.Layout({
          site,
          render,
        }),
      );
      const mobileMenuMatch = html.match(
        /<section id="classic-[^"]+-mobile-menu" class="classic-mobile-menu[^"]*"[\s\S]*?<\/section>/,
      );
      expect(mobileMenuMatch).not.toBeNull();
      const mobileMenuHtml = mobileMenuMatch?.[0] ?? "";
      expect(mobileMenuHtml).toContain('href="/admin/"');
      expect(mobileMenuHtml).toMatch(/<a href="\/admin\/"[^>]*class="classic-circle-btn/);
      expect(mobileMenuHtml).not.toContain('<a href="/admin/" class="classic-mobile-link">');
    }
  });

  test("renders universal layout slots cleanly and emits zero wrapper DOM when empty", async () => {
    const site = createTestSite();
    const emptyHtml = await renderHtmlDocument(
      themeClassic.Layout({
        site,
        render: { origin: "https://rin.example", pathname: "/" },
        children: <p>Main</p>,
      }),
    );
    expect(emptyHtml).not.toContain("rin-slot-banner");
    expect(emptyHtml).not.toContain("rin-slot-layout");
    expect(emptyHtml).not.toContain("rin-slot-before-main");
    expect(emptyHtml).not.toContain("rin-slot-after-main");
    expect(emptyHtml).not.toContain("rin-slot-footer-extra");

    const slottedHtml = await renderHtmlDocument(
      themeClassic.Layout({
        site,
        render: {
          origin: "https://rin.example",
          pathname: "/",
          pageBanner: <div>TopNotice</div>,
          pageBeforeMain: <div>TopAd</div>,
          pageSidebarLeft: <div>LeftRail</div>,
          pageSidebarRight: <div>RightRail</div>,
          pageAfterMain: <div>BottomAd</div>,
          footerExtra: <div>FooterSponsor</div>,
        } as never,
        children: <p>Main</p>,
      }),
    );
    expect(slottedHtml).toContain("rin-slot-banner");
    expect(slottedHtml).toContain("TopNotice");
    expect(slottedHtml).toContain('data-has-left="true"');
    expect(slottedHtml).toContain('data-has-right="true"');
    expect(slottedHtml).toContain("LeftRail");
    expect(slottedHtml).toContain("RightRail");
    expect(slottedHtml).toContain("TopAd");
    expect(slottedHtml).toContain("BottomAd");
    expect(slottedHtml).toContain("FooterSponsor");
  });

  test("renders custom footerHtml before footerExtra and copyright/RSS row (#608)", async () => {
    const site = {
      ...createTestSite(),
      footerHtml: '<p><a href="/icp">ICP 123456</a></p>',
    };
    const html = await renderHtmlDocument(
      themeClassic.Layout({
        site,
        render: {
          origin: "https://rin.example",
          pathname: "/",
          footerExtra: <span>ExtraSlot</span>,
        },
        children: <p>Main</p>,
      }),
    );

    const footerMatch = html.match(/<footer class="classic-footer[^"]*">[\s\S]*?<\/footer>/);
    expect(footerMatch).not.toBeNull();
    const footerHtml = footerMatch?.[0] ?? "";
    const customIdx = footerHtml.indexOf("classic-footer-custom");
    const extraIdx = footerHtml.indexOf("rin-slot-footer-extra");
    const copyrightIdx = footerHtml.indexOf("Powered by");
    const modeIdx = footerHtml.indexOf("classic-mode-switch");

    expect(customIdx).toBeGreaterThan(-1);
    expect(extraIdx).toBeGreaterThan(customIdx);
    expect(copyrightIdx).toBeGreaterThan(extraIdx);
    expect(modeIdx).toBeGreaterThan(copyrightIdx);
  });

  test("renders nav icons, iconOnly accessibility, and CSS hover tooltips across desktop and mobile (#609)", async () => {
    const svg = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/></svg>';
    const navItems = [
      { label: "Home", href: "/", active: true },
      {
        label: "GitHub",
        href: "https://github.com/openRin/Rin",
        external: true,
        iconSvg: svg,
        iconOnly: true,
        tooltip: "Source Code",
      },
      {
        label: "Sponsors",
        href: "/sponsors",
        iconUrl: "https://cdn.example/heart.svg",
        tooltip: "Support Rin",
      },
    ];

    for (const headerLayout of ["classic", "compact"] as const) {
      const site = { ...createTestSite({ headerLayout }), navItems };
      const html = await renderHtmlDocument(
        themeClassic.Layout({
          site,
          render: { origin: "https://rin.example", pathname: "/" },
        }),
      );

      const desktopNavRe =
        headerLayout === "classic"
          ? /<nav class="classic-nav-pill[^"]*"[\s\S]*?<\/nav>/
          : /<nav class="classic-nav-compact[^"]*"[\s\S]*?<\/nav>/;
      const desktopNav = html.match(desktopNavRe)?.[0] ?? "";
      expect(desktopNav).toContain('<span class="rin-nav-icon" aria-hidden="true"><svg');
      expect(desktopNav).toContain('aria-label="GitHub"');
      expect(desktopNav).toContain('<span class="rin-nav-label-sr">GitHub</span>');
      expect(desktopNav).toContain('title="Source Code"');
      expect(desktopNav).toContain('data-rin-tooltip="Source Code"');
      expect(desktopNav).toContain('<img src="https://cdn.example/heart.svg" alt=""/>');
      expect(desktopNav).toContain('title="Support Rin"');
      expect(desktopNav).toContain('data-rin-tooltip="Support Rin"');
      expect(desktopNav).toContain("Sponsors</a>");

      const mobileMenu =
        html.match(
          /<section id="classic-[^"]+-mobile-menu" class="classic-mobile-menu[^"]*"[\s\S]*?<\/section>/,
        )?.[0] ?? "";
      expect(mobileMenu).toContain('<span class="rin-nav-icon" aria-hidden="true"><svg');
      expect(mobileMenu).toContain("<span>GitHub</span>");
      expect(mobileMenu).toContain("<span>Sponsors</span>");
      expect(mobileMenu).toContain('title="Source Code"');
      expect(mobileMenu).not.toContain("rin-nav-label-sr");
      expect(mobileMenu).not.toContain("data-rin-tooltip=");
    }

    const classicLess = readClassicLessBundle();
    expect(classicLess).toMatch(/\.classic-nav-pill\s*\{[^}]*overflow:\s*visible;/);
    expect(classicLess).toMatch(/\.classic-nav-compact\s*\{[^}]*overflow:\s*visible;/);
  });

  test("renders slots.afterProse inside <article> below .rin-prose and before tags/author/comments (#607)", async () => {
    const site = createTestSite();
    const html = await renderHtmlDocument(
      themeClassic.pages.Entry!({
        model: {
          site,
          entry: {
            id: 7,
            slug: "slot-order",
            type: "post",
            status: "published",
            pinned: false,
            listed: true,
            coverImage: null,
            publishedAt: "2026-12-15T00:00:00Z",
            updatedAt: "2026-12-15T00:00:00Z",
            author: { id: 1, username: "xeu", displayName: "Xeu", avatarUrl: null },
            tags: [{ id: 1, slug: "rin", name: "Rin" }],
            locale: "en",
            requestedLocale: "en",
            isFallbackLocale: false,
            availableLocales: ["en"],
            title: "Slot Order",
            summary: "Summary",
            aiSummary: null,
            readingTimeMinutes: 1,
            contentMd: "Body text",
            renderedHtml: "<p>ProseBodyMarker</p>",
            toc: [],
            features: { hasCode: false, hasMath: false, hasMermaid: false, hasImages: false },
            renderVersion: 2,
            renderMode: "edge-fallback",
          },
          stats: { entryId: 7, pv: 10, uv: 4 },
          comments: [],
        },
        slots: {
          afterProse: <section data-slot="after-prose">LicenseNotice</section>,
          afterContent: <section data-slot="after-content">CommentsBlock</section>,
        },
        render: { origin: "https://rin.example", pathname: "/post/slot-order" },
      }),
    );

    const proseIdx = html.indexOf("ProseBodyMarker");
    const afterProseIdx = html.indexOf('data-slot="after-prose"');
    const tagIdx = html.indexOf("classic-tag-link");
    const articleCloseIdx = html.indexOf("</article>");
    const afterContentIdx = html.indexOf('data-slot="after-content"');

    expect(proseIdx).toBeGreaterThan(-1);
    expect(afterProseIdx).toBeGreaterThan(proseIdx);
    expect(tagIdx).toBeGreaterThan(afterProseIdx);
    expect(articleCloseIdx).toBeGreaterThan(tagIdx);
    expect(afterContentIdx).toBeGreaterThan(articleCloseIdx);
  });

  test("Entry never renders cover figure even with coverImage and legacy showCoverInEntry while still emitting og:image", async () => {
    const legacySite: ThemeSiteViewModel = {
      ...createTestSite(),
      themeSettings: {
        ...createTestSite().themeSettings,
        showCoverInEntry: true,
      },
    };
    const render = { origin: "https://rin.example", pathname: "/post/no-entry-cover" };
    const html = await renderHtmlDocument(
      themeClassic.pages.Entry!({
        model: {
          site: legacySite,
          entry: {
            id: 9,
            slug: "no-entry-cover",
            type: "post",
            status: "published",
            pinned: false,
            listed: true,
            coverImage: "/blob/uploads/hero.png",
            publishedAt: "2026-12-15T00:00:00Z",
            updatedAt: "2026-12-15T00:00:00Z",
            author: { id: 1, username: "xeu", displayName: "Xeu", avatarUrl: null },
            tags: [],
            locale: "en",
            requestedLocale: "en",
            isFallbackLocale: false,
            availableLocales: ["en"],
            title: "Cover Meta Only",
            summary: "Summary",
            aiSummary: null,
            readingTimeMinutes: 1,
            contentMd: "Body text without cover image",
            renderedHtml: "<p>Body text without cover image</p>",
            toc: [],
            features: { hasCode: false, hasMath: false, hasMermaid: false, hasImages: false },
            renderVersion: 2,
            renderMode: "edge-fallback",
          },
          stats: { entryId: 9, pv: 0, uv: 0 },
          comments: [],
        },
        slots: {},
        render,
      }),
    );

    expect(html).not.toContain("classic-entry-cover");
    expect(html).toContain(
      '<meta property="og:image" content="https://rin.example/blob/uploads/hero.png"/>',
    );
    expect(html).toContain(
      '<meta name="twitter:image" content="https://rin.example/blob/uploads/hero.png"/>',
    );
    expect(html).toContain("data-rin-entry-admin-actions");
    expect(html).toContain('data-entry-id="9"');
    expect(html).toContain('data-entry-pinned="0"');
    expect(html).toContain('data-entry-slug="no-entry-cover"');

    const classicLess = readClassicLessBundle();
    expect(classicLess).toContain(".classic-entry-admin-actions");
    expect(classicLess).not.toContain("classic-entry-cover");
  });

  test("TOC enhance script handles explicit smooth scrolling, URI-decoded heading IDs, and removes inset left accent border", () => {
    expect(() => new Function(BODY_ENHANCE_SCRIPT)).not.toThrow();
    expect(BODY_ENHANCE_SCRIPT).toContain("decodeURIComponent");
    expect(BODY_ENHANCE_SCRIPT).toContain("ev.preventDefault()");
    expect(BODY_ENHANCE_SCRIPT).toContain("window.scrollTo(");
    expect(BODY_ENHANCE_SCRIPT).toContain("--header-scroll-offset");
    expect(BODY_ENHANCE_SCRIPT).toContain("window.history.replaceState");

    const classicLess = readClassicLessBundle();
    expect(classicLess).not.toContain("box-shadow: inset 2px 0 0 var(--classic-theme)");
  });

  test("marks long coverless summaries with data-long-summary while leaving short and covered cards untouched", async () => {
    expect(isLongCoverlessSummary("")).toBe(false);
    expect(isLongCoverlessSummary("Short manual summary.")).toBe(false);
    expect(isLongCoverlessSummary("这是一段简短的手写摘要，只有两三行。")).toBe(false);
    expect(isLongCoverlessSummary("中文长摘要内容测试".repeat(20))).toBe(true);
    expect(
      isLongCoverlessSummary("Long English excerpt content for coverless card. ".repeat(8)),
    ).toBe(true);

    const render = { origin: "https://rin.example", pathname: "/" };
    const longCjkSummary =
      "在双列卡片布局中，没有封面图的文章会展开更多摘要行并仅在内容足够长时启用底部渐隐，避免短摘要被误淡出。".repeat(
        4,
      );
    const baseEntry = {
      type: "post" as const,
      status: "published" as const,
      pinned: false,
      listed: true,
      publishedAt: "2026-12-18T00:00:00Z",
      updatedAt: "2026-12-18T00:00:00Z",
      author: { id: 1, username: "xeu", displayName: "Xeu", avatarUrl: null },
      tags: [],
      locale: "en" as const,
      requestedLocale: "en" as const,
      isFallbackLocale: false,
      availableLocales: ["en" as const],
      aiSummary: null,
      readingTimeMinutes: 3,
    };

    const shortCoverless = {
      ...baseEntry,
      id: 1,
      slug: "short-coverless",
      title: "Short Coverless",
      summary: "Concise manual summary.",
      coverImage: null,
    };
    const longCoverless = {
      ...baseEntry,
      id: 2,
      slug: "long-coverless",
      title: "Long Coverless",
      summary: longCjkSummary,
      coverImage: null,
    };
    const longCovered = {
      ...baseEntry,
      id: 3,
      slug: "long-covered",
      title: "Long Covered",
      summary: longCjkSummary,
      coverImage: "https://rin.example/cover.webp",
    };

    const gridSite = createTestSite({ feedLayout: "masonry", showCoverInList: true });
    const html = await renderHtmlDocument(
      themeClassic.pages.Home!({
        model: {
          site: gridSite,
          entries: [shortCoverless, longCoverless, longCovered],
          total: 3,
          page: 1,
          pageSize: 10,
        },
        slots: {},
        render,
      }),
    );

    expect(html).toContain('<p class="classic-card-summary">Concise manual summary.</p>');
    expect(html).toContain(
      `<p class="classic-card-summary" data-long-summary="true">${longCjkSummary}</p>`,
    );
    // Only the long coverless card gets data-long-summary="true" (NOT the short coverless or long covered card)
    expect(html.match(/data-long-summary="true"/g)?.length).toBe(1);

    // When showCoverInList is false, the covered entry becomes coverless and also gets data-long-summary="true"
    const noCoverSite = createTestSite({ feedLayout: "masonry", showCoverInList: false });
    const noCoverHtml = await renderHtmlDocument(
      themeClassic.pages.Home!({
        model: {
          site: noCoverSite,
          entries: [longCovered],
          total: 1,
          page: 1,
          pageSize: 10,
        },
        slots: {},
        render,
      }),
    );
    expect(noCoverHtml).toContain('data-long-summary="true"');

    const classicLess = readClassicLessBundle();
    expect(classicLess).toContain("-webkit-line-clamp: 9;");
    expect(classicLess).toContain("line-height: 1.72;");
    expect(classicLess).toContain('&[data-long-summary="true"]');
    expect(classicLess).toContain("mask-image:");
  });

  test("renders activeIcon on active routes and default icon on inactive routes or when activeIcon is omitted", async () => {
    const defaultHomeSvg = '<svg viewBox="0 0 24 24"><path d="M3 10L12 3L21 10"/></svg>';
    const activeHomeSvg =
      '<svg viewBox="0 0 24 24"><path d="M3 10L12 3L21 10" fill="currentColor"/></svg>';
    const defaultArchiveSvg =
      '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16"/></svg>';

    const publicSite = {
      initialized: true,
      siteName: "Rin Classic",
      siteDescription: "A fast blog",
      siteAvatar: "/avatar.png",
      siteFavicon: "",
      footerHtml: "",
      activeThemeId: "classic",
      themeSettings: {},
      i18n: {
        defaultLocale: "en" as const,
        enabledLocales: ["en" as const],
        showUntranslatedInList: true,
      },
      modules: createTestSite().modules,
      cacheEpoch: 1,
      pageSize: 10,
      turnstileSiteKey: "",
      navigation: [
        {
          id: "home",
          kind: "builtin" as const,
          target: "/",
          visible: true,
          icon: defaultHomeSvg,
          activeIcon: activeHomeSvg,
        },
        {
          id: "archive",
          kind: "builtin" as const,
          target: "/archive",
          visible: true,
          icon: defaultArchiveSvg,
        },
        {
          id: "about",
          kind: "custom" as const,
          href: "/about",
          label: "About",
          visible: true,
          icon: "https://cdn.example/about-outline.svg",
          activeIcon: "https://cdn.example/about-solid.svg",
        },
      ],
    };

    const pluginNavItems = [
      { id: "/", label: "Home", path: "/" },
      { id: "/archive", label: "Archive", path: "/archive" },
    ];
    const t = createTranslator("en");

    const homeNavItems = buildThemeNavItems(publicSite, "en", "/", t, pluginNavItems);
    const aboutNavItems = buildThemeNavItems(publicSite, "en", "/about", t, pluginNavItems);
    const archiveNavItems = buildThemeNavItems(publicSite, "en", "/archive", t, pluginNavItems);

    for (const headerLayout of ["classic", "compact"] as const) {
      const desktopNavRe =
        headerLayout === "classic"
          ? /<nav class="classic-nav-pill[^"]*"[\s\S]*?<\/nav>/
          : /<nav class="classic-nav-compact[^"]*"[\s\S]*?<\/nav>/;
      const mobileMenuRe =
        /<section id="classic-[^"]+-mobile-menu" class="classic-mobile-menu[^"]*"[\s\S]*?<\/section>/;

      // Active route "/": Home renders activeIconSvg; About renders default outline URL; Archive renders default SVG
      const homeHtml = await renderHtmlDocument(
        themeClassic.Layout({
          site: { ...createTestSite({ headerLayout }), navItems: homeNavItems },
          render: { origin: "https://rin.example", pathname: "/" },
        }),
      );
      for (const section of [
        homeHtml.match(desktopNavRe)?.[0] ?? "",
        homeHtml.match(mobileMenuRe)?.[0] ?? "",
      ]) {
        expect(section).toContain(activeHomeSvg);
        expect(section).not.toContain(defaultHomeSvg);
        expect(section).toContain('src="https://cdn.example/about-outline.svg"');
        expect(section).not.toContain('src="https://cdn.example/about-solid.svg"');
        expect(section).toContain(defaultArchiveSvg);
      }

      // Active route "/about": Home falls back to defaultHomeSvg; About swaps to active solid URL
      const aboutHtml = await renderHtmlDocument(
        themeClassic.Layout({
          site: { ...createTestSite({ headerLayout }), navItems: aboutNavItems },
          render: { origin: "https://rin.example", pathname: "/about" },
        }),
      );
      for (const section of [
        aboutHtml.match(desktopNavRe)?.[0] ?? "",
        aboutHtml.match(mobileMenuRe)?.[0] ?? "",
      ]) {
        expect(section).toContain(defaultHomeSvg);
        expect(section).not.toContain(activeHomeSvg);
        expect(section).toContain('src="https://cdn.example/about-solid.svg"');
        expect(section).not.toContain('src="https://cdn.example/about-outline.svg"');
      }

      // Active route "/archive" (activeIcon omitted): Archive still renders defaultArchiveSvg cleanly
      const archiveHtml = await renderHtmlDocument(
        themeClassic.Layout({
          site: { ...createTestSite({ headerLayout }), navItems: archiveNavItems },
          render: { origin: "https://rin.example", pathname: "/archive" },
        }),
      );
      for (const section of [
        archiveHtml.match(desktopNavRe)?.[0] ?? "",
        archiveHtml.match(mobileMenuRe)?.[0] ?? "",
      ]) {
        expect(section).toContain(defaultArchiveSvg);
        expect(section).toContain(defaultHomeSvg);
        expect(section).not.toContain(activeHomeSvg);
      }
    }

    // Direct ThemeNavItem with distinct iconSvg + activeIconSvg respects active flag in ClassicHeader
    const directHtml = await renderHtmlDocument(
      themeClassic.Layout({
        site: {
          ...createTestSite(),
          navItems: [
            {
              label: "Home",
              href: "/",
              active: true,
              iconSvg: defaultHomeSvg,
              activeIconSvg: activeHomeSvg,
            },
            {
              label: "About",
              href: "/about",
              active: false,
              iconUrl: "https://cdn.example/about-outline.svg",
              activeIconUrl: "https://cdn.example/about-solid.svg",
            },
          ],
        },
        render: { origin: "https://rin.example", pathname: "/" },
      }),
    );
    expect(directHtml).toContain(activeHomeSvg);
    expect(directHtml).not.toContain(defaultHomeSvg);
    expect(directHtml).toContain('src="https://cdn.example/about-outline.svg"');
    expect(directHtml).not.toContain('src="https://cdn.example/about-solid.svg"');
  });

  test("renders password-protected lock card on Entry and lock badge on FeedCard (#516)", async () => {
    const site = createTestSite();
    const protectedSummary = {
      id: 77,
      slug: "secret-notes",
      type: "post" as const,
      status: "published" as const,
      pinned: false,
      listed: true,
      coverImage: null,
      publishedAt: "2026-12-18T00:00:00Z",
      updatedAt: "2026-12-18T00:00:00Z",
      author: { id: 1, username: "xeu", displayName: "Xeu", avatarUrl: null },
      tags: [],
      locale: "en" as const,
      requestedLocale: "en" as const,
      isFallbackLocale: false,
      availableLocales: ["en" as const],
      title: "Secret Notes",
      summary: "",
      aiSummary: null,
      readingTimeMinutes: 0,
      isProtected: true,
      passwordHint: "Ask the author",
    };

    const homeHtml = await renderHtmlDocument(
      themeClassic.pages.Home!({
        model: { site, entries: [protectedSummary], total: 1, page: 1, pageSize: 10 },
        slots: {},
        render: { origin: "https://rin.example", pathname: "/" },
      }),
    );
    expect(homeHtml).toContain("classic-card-protected");
    expect(homeHtml).toContain("Protected");

    const entryHtml = await renderHtmlDocument(
      themeClassic.pages.Entry!({
        model: {
          site,
          entry: {
            ...protectedSummary,
            contentMd: "",
            renderedHtml: "",
            toc: [],
            features: { hasCode: false, hasMath: false, hasMermaid: false, hasImages: false },
            renderVersion: 2,
            renderMode: "edge-fallback",
          },
          stats: { entryId: 77, pv: 0, uv: 0 },
          comments: [],
        },
        slots: {},
        render: { origin: "https://rin.example", pathname: "/post/secret-notes" },
      }),
    );
    expect(entryHtml).toContain('data-rin-island="entry-unlock"');
    expect(entryHtml).toContain('data-slug="secret-notes"');
    expect(entryHtml).toContain('data-locale="en"');
    expect(entryHtml).toContain("Ask the author");
    expect(entryHtml).toContain('type="password"');
    expect(entryHtml).toContain('data-rin-unlock-input=""');
    expect(entryHtml).toContain('data-rin-unlock-toggle=""');
    expect(entryHtml).toContain('aria-pressed="false"');
    expect(entryHtml).toContain('class="classic-entry-lock-btn"');
    expect(entryHtml).not.toContain("classic-pill-btn classic-entry-lock-btn");
    expect(entryHtml).not.toContain('name="password"');
    expect(entryHtml).toContain('id="rin-toc"');
    expect(entryHtml).toContain('data-rin-comments-toc-anchor=""');
    expect(entryHtml).toContain('data-rin-toc-list=""');
    expect(entryHtml).not.toContain('class="rin-prose classic-prose"');

    const entryDetailLess = await Bun.file(
      new URL("../styles/_entry-detail.less", import.meta.url),
    ).text();
    const lockBlock = entryDetailLess.match(/\.classic-entry-lock\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
    expect(lockBlock).toContain("background: var(--classic-surface);");
    expect(lockBlock).toContain("max-width: 24rem;");
    const iconBlock =
      entryDetailLess.match(/\.classic-entry-lock-icon\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
    expect(iconBlock).not.toContain("var(--classic-theme)");
    const formBlock =
      entryDetailLess.match(/\.classic-entry-lock-form\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
    expect(formBlock).toContain("flex-direction: column;");

    const aiSite = { ...site, modules: { ...site.modules, "ai-summary": true } };
    const aiProtectedHtml = await renderHtmlDocument(
      themeClassic.pages.Entry!({
        model: {
          site: aiSite,
          entry: {
            ...protectedSummary,
            contentMd: "",
            renderedHtml: "",
            toc: [],
            features: { hasCode: false, hasMath: false, hasMermaid: false, hasImages: false },
            renderVersion: 2,
            renderMode: "edge-fallback",
          },
          stats: { entryId: 77, pv: 0, uv: 0 },
          comments: [],
        },
        slots: {},
        render: { origin: "https://rin.example", pathname: "/post/secret-notes" },
      }),
    );
    expect(aiProtectedHtml).not.toContain("classic-ai-summary");
    expect(aiProtectedHtml).not.toContain("data-rin-ai-summary");

    const aiSlottedHtml = await renderHtmlDocument(
      themeClassic.pages.Entry!({
        model: {
          site: aiSite,
          entry: {
            ...protectedSummary,
            isProtected: false,
            aiSummary: "Short summary.",
            contentMd: "Hello",
            renderedHtml: "<p>Hello</p>",
            toc: [],
            features: { hasCode: false, hasMath: false, hasMermaid: false, hasImages: false },
            renderVersion: 2,
            renderMode: "edge-fallback",
          },
          stats: { entryId: 77, pv: 0, uv: 0 },
          comments: [],
        },
        slots: {
          beforeContent: (
            <aside class="rin-ai-summary">
              <p class="rin-ai-summary-body" data-rin-ai-summary-body="">
                Short summary.
              </p>
            </aside>
          ),
        },
        render: { origin: "https://rin.example", pathname: "/post/secret-notes" },
      }),
    );
    expect(aiSlottedHtml).toContain('data-rin-ai-summary-body=""');
    expect(aiSlottedHtml).toContain("Short summary.");

    const pagesLess = readFileSync(new URL("../styles/_pages.less", import.meta.url), "utf-8");
    expect(pagesLess).toContain(".classic-entry-article > .rin-prose");
  });

  test("emits data-header-behavior on <html>, adds entry horizontal padding, and aligns sticky TOC top with article card", async () => {
    for (const behavior of ["fixed", "static", "reveal"] as const) {
      const html = await renderHtmlDocument(
        themeClassic.Layout({
          site: createTestSite({ headerBehavior: behavior }),
          render: { origin: "https://rin.example", pathname: "/post/demo" },
          children: null,
        }),
      );
      expect(html).toContain(`data-header-behavior="${behavior}"`);
    }

    const tokensLess = readFileSync(
      new URL("../styles/_tokens-base.less", import.meta.url),
      "utf-8",
    );
    expect(tokensLess).toContain("--classic-sticky-top: 5rem;");
    expect(tokensLess).toContain('[data-header-behavior="static"]');
    expect(tokensLess).toContain("--classic-sticky-top: 1.5rem;");

    const entryLess = readFileSync(
      new URL("../styles/_entry-detail.less", import.meta.url),
      "utf-8",
    );
    expect(entryLess).toContain("padding-inline: 1.5rem;");
    expect(entryLess).toContain("padding-inline: 2rem;");
    expect(entryLess).toContain(".rin-slot-main .classic-entry-layout");
    expect(entryLess).toContain("@media (min-width: 1440px)");

    const tocLess = readFileSync(new URL("../styles/_toc.less", import.meta.url), "utf-8");
    expect(tocLess).toContain("top: var(--classic-sticky-top, 5rem);");
    expect(tocLess).not.toContain("top: 5.5rem;");
    expect(tocLess).toContain(
      "max-height: calc(100dvh - var(--classic-sticky-top, 5rem) - 1.5rem);",
    );
    expect(tocLess).toContain("display: flex;");
    expect(tocLess).toContain("flex-direction: column;");
    expect(tocLess).toContain("flex-shrink: 0;");
    expect(tocLess).toContain("flex: 0 1 auto;");
    expect(tocLess).toContain("min-height: 0;");
    expect(tocLess).not.toContain(
      "max-height: calc(100vh - var(--classic-sticky-top, 5rem) - 4.75rem);",
    );

    const layoutMiscLess = readFileSync(
      new URL("../styles/_layout-misc.less", import.meta.url),
      "utf-8",
    );
    expect(layoutMiscLess).toContain("--rin-slot-sidebar-top: var(--classic-sticky-top, 5rem);");
  });

  test("aligns non-Shiki code block colors with Shiki github-light/dark tokens", () => {
    const tokensLess = readFileSync(
      new URL("../styles/_tokens-base.less", import.meta.url),
      "utf-8",
    );
    expect(tokensLess).toContain("--rin-code-bg: #ffffff;");
    expect(tokensLess).toContain("--rin-code-fg: #24292e;");
    expect(tokensLess).toContain("--rin-code-bg: #24292e;");
    expect(tokensLess).toContain("--rin-code-fg: #e1e4e8;");

    const pagesLess = readFileSync(new URL("../styles/_pages.less", import.meta.url), "utf-8");
    const preMatch = pagesLess.match(/pre:not\(\.shiki\)\s*\{([^}]*)\}/);
    expect(preMatch).not.toBeNull();
    expect(preMatch?.[1]).toContain("color: var(--rin-code-fg);");
    expect(preMatch?.[1]).toContain("background-color: var(--rin-code-bg);");
    expect(preMatch?.[1]).not.toContain("var(--classic-surface-muted)");
    expect(pagesLess).toMatch(
      /:not\(pre\)\s*>\s*code\s*\{[^}]*background-color:\s*var\(--classic-surface-muted\);/,
    );
  });

  test("renders compact wrapping tags pill cloud in a clean white card", async () => {
    const html = await renderHtmlDocument(
      themeClassic.pages.Tags!({
        model: {
          site: createTestSite(),
          tags: [
            { id: 1, name: "Android", slug: "android", count: 6 },
            { id: 2, name: "Compose", slug: "compose", count: 4 },
          ],
        },
        slots: {},
        render: { origin: "https://rin.example", pathname: "/tags" },
      }),
    );

    expect(html).toContain('class="classic-tags-card"');
    expect(html).toContain('class="classic-tags-cloud"');
    expect(html).toContain('class="classic-tag-chip"');
    expect(html).toContain('<span class="classic-tag-chip-count">6</span>');
    expect(html).toContain("Android");
    expect(html).not.toContain("classic-tags-row");
  });

  test("displays formatted Rin version in ClassicFooter when appVersion is provided", async () => {
    const withDev = await renderHtmlDocument(
      themeClassic.Layout({
        site: { ...createTestSite(), appVersion: "1.0.2-dev" },
        render: { origin: "https://rin.example", pathname: "/" },
        children: null,
      }),
    );
    expect(withDev).toContain('<span class="classic-footer-version"> v1.0.2-dev</span>');

    const withDevSha = await renderHtmlDocument(
      themeClassic.Layout({
        site: { ...createTestSite(), appVersion: "1.2.0-dev+57ca06c" },
        render: { origin: "https://rin.example", pathname: "/" },
        children: null,
      }),
    );
    expect(withDevSha).toContain('<span class="classic-footer-version"> v1.2.0-dev+57ca06c</span>');

    const withPrefixed = await renderHtmlDocument(
      themeClassic.Layout({
        site: { ...createTestSite(), appVersion: "v1.0.2" },
        render: { origin: "https://rin.example", pathname: "/" },
        children: null,
      }),
    );
    expect(withPrefixed).toContain('<span class="classic-footer-version"> v1.0.2</span>');

    const withoutVersion = await renderHtmlDocument(
      themeClassic.Layout({
        site: createTestSite(),
        render: { origin: "https://rin.example", pathname: "/" },
        children: null,
      }),
    );
    expect(withoutVersion).not.toContain("classic-footer-version");
  });

  test("emits multi-size favicon links for non-SVG variants and falls back cleanly for SVG or missing variants", async () => {
    const render = { origin: "https://rin.example", pathname: "/" };

    const multiSizeSite = {
      ...createTestSite(),
      siteFavicon: "https://cdn.example/favicon.webp",
      siteFaviconVariants: {
        sm: "https://cdn.example/favicon-32.webp",
        md: "https://cdn.example/favicon-64.webp",
        apple: "https://cdn.example/favicon-180.png",
      },
    };
    const multiSizeHtml = await renderHtmlDocument(
      themeClassic.Layout({ site: multiSizeSite, render, children: null }),
    );
    expect(multiSizeHtml).toContain(
      '<link rel="icon" href="https://cdn.example/favicon-32.webp" sizes="32x32" type="image/webp"/>',
    );
    expect(multiSizeHtml).toContain(
      '<link rel="icon" href="https://cdn.example/favicon-64.webp" sizes="64x64" type="image/webp"/>',
    );
    expect(multiSizeHtml).toContain(
      '<link rel="apple-touch-icon" href="https://cdn.example/favicon-180.png" sizes="180x180"/>',
    );

    const noAppleVariantSite = {
      ...createTestSite(),
      siteFavicon: "https://cdn.example/favicon.png",
      siteFaviconVariants: {
        sm: "https://cdn.example/favicon-32.png",
      },
    };
    const noAppleVariantHtml = await renderHtmlDocument(
      themeClassic.Layout({ site: noAppleVariantSite, render, children: null }),
    );
    expect(noAppleVariantHtml).toContain(
      '<link rel="icon" href="https://cdn.example/favicon-32.png" sizes="32x32" type="image/png"/>',
    );
    expect(noAppleVariantHtml).not.toContain('sizes="64x64"');
    expect(noAppleVariantHtml).toContain(
      '<link rel="apple-touch-icon" href="https://cdn.example/favicon.png" sizes="180x180"/>',
    );

    const svgFaviconSite = {
      ...createTestSite(),
      siteFavicon: "https://cdn.example/favicon.svg",
      siteFaviconVariants: {
        sm: "https://cdn.example/favicon-32.webp",
        md: "https://cdn.example/favicon-64.webp",
        apple: "https://cdn.example/favicon-180.png",
      },
    };
    const svgFaviconHtml = await renderHtmlDocument(
      themeClassic.Layout({ site: svgFaviconSite, render, children: null }),
    );
    expect(svgFaviconHtml).toContain(
      '<link rel="icon" href="https://cdn.example/favicon.svg" type="image/svg+xml"/>',
    );
    expect(svgFaviconHtml).toContain(
      '<link rel="apple-touch-icon" href="https://cdn.example/favicon.svg"/>',
    );
    expect(svgFaviconHtml).not.toContain('sizes="32x32"');
    expect(svgFaviconHtml).not.toContain('sizes="64x64"');
    expect(svgFaviconHtml).not.toContain('sizes="180x180"');

    const fallbackSite = {
      ...createTestSite(),
      siteFavicon: "https://cdn.example/icon.png",
    };
    const fallbackHtml = await renderHtmlDocument(
      themeClassic.Layout({ site: fallbackSite, render, children: null }),
    );
    expect(fallbackHtml).toContain(
      '<link rel="icon" href="https://cdn.example/icon.png" type="image/png"/>',
    );
    expect(fallbackHtml).toContain(
      '<link rel="apple-touch-icon" href="https://cdn.example/icon.png"/>',
    );
    expect(fallbackHtml).not.toContain('sizes="32x32"');
    expect(fallbackHtml).not.toContain('sizes="64x64"');
    expect(fallbackHtml).not.toContain('sizes="180x180"');
  });

  test("renders responsive 1x/2x srcset for non-SVG siteAvatar variants and keeps SVG single src", async () => {
    const render = { origin: "https://rin.example", pathname: "/" };

    const variantAvatarSite = {
      ...createTestSite(),
      siteAvatar: "https://cdn.example/avatar.webp",
      siteAvatarVariants: {
        sm: "https://cdn.example/avatar-32.webp",
        md: "https://cdn.example/avatar-64.webp",
      },
    };
    const variantHtml = await renderHtmlDocument(
      themeClassic.Layout({ site: variantAvatarSite, render, children: null }),
    );
    expect(variantHtml).toContain('src="https://cdn.example/avatar-32.webp"');
    expect(variantHtml).toContain(
      'srcset="https://cdn.example/avatar-32.webp 1x, https://cdn.example/avatar-64.webp 2x"',
    );
    expect(variantHtml).toContain('width="32" height="32"');

    const svgAvatarSite = {
      ...createTestSite(),
      siteAvatar: "https://cdn.example/logo.svg",
      siteAvatarVariants: {
        sm: "https://cdn.example/avatar-32.webp",
        md: "https://cdn.example/avatar-64.webp",
      },
    };
    const svgHtml = await renderHtmlDocument(
      themeClassic.Layout({ site: svgAvatarSite, render, children: null }),
    );
    expect(svgHtml).toContain('src="https://cdn.example/logo.svg"');
    expect(svgHtml).not.toContain("srcset=");
    expect(svgHtml).toContain('width="32" height="32"');
  });

  test("omits trapped mobile menu backdrop mask while keeping toggle, outside-click, and Escape close", async () => {
    const render = { origin: "https://rin.example", pathname: "/" };

    for (const headerLayout of ["classic", "compact"] as const) {
      const site = createTestSite({ headerLayout });
      const html = await renderHtmlDocument(
        themeClassic.Layout({
          site,
          render,
          children: null,
        }),
      );
      expect(html).not.toContain("classic-mobile-backdrop");
      expect(html).not.toContain("data-classic-menu-backdrop");
      expect(html).toContain('data-classic-menu-toggle=""');
      expect(html).toContain('class="classic-mobile-menu classic-shadow"');
    }

    const less = readClassicLessBundle();
    expect(less).not.toContain(".classic-mobile-backdrop");
    expect(less).not.toContain("body:has(.classic-mobile-menu.is-open)");

    expect(BODY_ENHANCE_SCRIPT).not.toContain("data-classic-menu-backdrop");
    expect(BODY_ENHANCE_SCRIPT).toContain("data-classic-menu-toggle");
    expect(BODY_ENHANCE_SCRIPT).toContain("!tg.contains(ev.target)&&!menu.contains(ev.target)");
    expect(BODY_ENHANCE_SCRIPT).toContain('ev.key==="Escape"');
    expect(() => new Function(BODY_ENHANCE_SCRIPT)).not.toThrow();
  });

  test("keeps light default #fc466b and wraps dark default accent in :where() so custom accentColor wins in dark mode", async () => {
    const tokensLess = readFileSync(
      new URL("../styles/_tokens-base.less", import.meta.url),
      "utf-8",
    );
    expect(tokensLess).toMatch(
      /:where\(html\.theme-classic\)\s*\{[^}]*--classic-theme:\s*#fc466b;[^}]*--classic-theme-rgb:\s*252 70 107;[^}]*--rin-accent-text:\s*#c81e51;[^}]*--rin-accent-solid:\s*#c81e51;/,
    );
    expect(tokensLess).toMatch(
      /:where\(html\.theme-classic\.dark\),\s*:where\(html\.theme-classic\[data-color-mode="dark"\]\)\s*\{[^}]*--classic-theme:\s*#ff7491;[^}]*--classic-theme-rgb:\s*255 116 145;[^}]*--classic-theme-hover:\s*#ff8aa3;[^}]*--rin-accent-text:\s*#ff8aa3;[^}]*--rin-accent-solid:\s*#ff7491;/,
    );
    // Ensure high-specificity html.theme-classic / &.dark blocks do not override custom accentColor.
    const darkBlock = tokensLess.match(/&\.dark,\s*&\[data-color-mode="dark"\]\s*\{([^}]*)\}/);
    expect(darkBlock).not.toBeNull();
    expect(darkBlock?.[1]).not.toContain("--classic-theme:");
    expect(darkBlock?.[1]).not.toContain("--classic-theme-rgb:");
    expect(darkBlock?.[1]).toContain("--rin-accent-foreground: #171717;");

    const customPalette = resolveClassicPalette("#336699");
    const customSite = createTestSite({ accentColor: "#336699" });
    const html = await renderHtmlDocument(
      themeClassic.Layout({
        site: customSite,
        render: { origin: "https://rin.example", pathname: "/" },
        children: null,
      }),
    );
    expect(html).toContain("html.theme-classic { --classic-theme: #336699;");
    expect(html).toContain("--rin-accent-text:");
    expect(html).toContain('html.theme-classic.dark, html.theme-classic[data-color-mode="dark"]');
    expect(html).toContain(
      `--classic-theme: ${customPalette.darkSolid}; --classic-theme-rgb: ${customPalette.darkThemeRgb};`,
    );
  });

  test("renders multi-level groups, fold divider items, active propagation, and mobile collapsible groups", async () => {
    const navItems: ExtendedNavItem[] = [
      { label: "Home", href: "/", active: false },
      {
        label: "Explore",
        href: "/explore",
        children: [
          { label: "Tags", href: "/tags", active: true },
          { label: "Archive", href: "/archive" },
        ],
      },
      {
        label: "GitHub",
        href: "https://github.com/openRin/Rin",
        external: true,
        iconSvg: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/></svg>',
        iconOnly: true,
      },
      { label: "Friends", href: "/friends", folded: true },
      {
        label: "More Stuff",
        href: "/more",
        folded: true,
        children: [
          { label: "Moments", href: "/moments", active: true },
          { label: "About", href: "/post/about" },
        ],
      },
    ];

    for (const headerLayout of ["classic", "compact"] as const) {
      const site = { ...createTestSite({ headerLayout }), navItems };
      const html = await renderHtmlDocument(
        themeClassic.Layout({
          site,
          render: { origin: "https://rin.example", pathname: "/tags" },
        }),
      );

      const expectedVariant = headerLayout === "compact" ? "compact" : "pill";
      const desktopNavRe =
        headerLayout === "classic"
          ? /<nav class="classic-nav-pill[^"]*"[\s\S]*?<\/nav>/
          : /<nav class="classic-nav-compact[^"]*"[\s\S]*?<\/nav>/;
      const desktopNav = html.match(desktopNavRe)?.[0] ?? "";
      expect(desktopNav).toContain('data-rin-nav-overflow=""');
      expect(desktopNav).toContain(`data-nav-variant="${expectedVariant}"`);
      expect(desktopNav).toContain('data-rin-nav-group=""');
      expect(desktopNav).toContain('data-active="true"');
      // WAI-ARIA Disclosure pattern: aria-expanded + aria-controls without menu/menuitem roles
      expect(desktopNav).toContain('aria-expanded="false"');
      expect(desktopNav).toContain(`aria-controls="classic-nav-${expectedVariant}-group-1"`);
      expect(desktopNav).toContain(`id="classic-nav-${expectedVariant}-group-1"`);
      expect(desktopNav).toContain(`aria-controls="classic-nav-${expectedVariant}-more"`);
      expect(desktopNav).toContain(`id="classic-nav-${expectedVariant}-more"`);
      expect(desktopNav).not.toContain('aria-haspopup="menu"');
      expect(desktopNav).not.toContain('role="menu"');
      expect(desktopNav).not.toContain('role="menuitem"');
      expect(desktopNav).toContain('data-rin-nav-more=""');
      expect(desktopNav).toContain('data-has-active="true"');
      expect(desktopNav).toContain('data-rin-nav-auto-slot=""');
      expect(desktopNav).toContain('class="classic-nav-folded-slot"');
      expect(desktopNav).toContain('<div class="classic-nav-menu-heading">More Stuff</div>');
      expect(desktopNav).toContain('href="/friends"');
      expect(desktopNav).toContain('href="/moments"');
      expect(desktopNav).toContain('href="/post/about"');
      expect(desktopNav).toContain(">More<");
      // Folded group heading should not be wrapped in nested dropdown menu inside More
      expect(desktopNav.match(/data-rin-nav-group=""/g)).toHaveLength(1);

      const mobileMenu =
        html.match(
          /<section id="classic-[^"]+-mobile-menu" class="classic-mobile-menu[^"]*"[\s\S]*?<\/section>/,
        )?.[0] ?? "";
      // Mobile menu renders BOTH pinned and folded items with collapsible <details> groups
      expect(mobileMenu).toContain('href="/"');
      expect(mobileMenu).toContain('href="/friends"');
      expect(mobileMenu).toContain('href="/moments"');
      expect(mobileMenu).toContain('href="/post/about"');
      expect(mobileMenu).toContain('<details class="classic-mobile-group" open>');
      expect(mobileMenu).toContain("classic-mobile-group-summary");
      expect(mobileMenu).toContain("classic-mobile-link is-nested");
    }

    // Without folded items, More wrapper starts hidden
    const noFoldSite = {
      ...createTestSite({ headerLayout: "classic" }),
      navItems: [{ label: "Home", href: "/", active: true }],
    };
    const noFoldHtml = await renderHtmlDocument(
      themeClassic.Layout({
        site: noFoldSite,
        render: { origin: "https://rin.example", pathname: "/" },
      }),
    );
    expect(noFoldHtml).toContain('data-rin-nav-more="" hidden>');
    expect(noFoldHtml).not.toContain('class="classic-nav-folded-slot"');

    // Styles obey zero left-border rule, unhide SR labels in menus, and enforce disclosure UX polish
    const navLess = [
      readFileSync(new URL("../styles/_header-nav.less", import.meta.url), "utf-8"),
      readFileSync(new URL("../styles/_nav-dropdown.less", import.meta.url), "utf-8"),
      readFileSync(new URL("../styles/_layout-misc.less", import.meta.url), "utf-8"),
    ].join("\n");
    expect(navLess).not.toMatch(/border-left|border-inline-start/);
    expect(navLess).toContain(".classic-compact-desktop > .classic-brand");
    expect(navLess).toContain("max-width: 40%;");
    expect(navLess).toContain(".classic-compact-desktop > .classic-header-right");
    expect(navLess).toContain("flex: 1 1 auto;");
    expect(navLess).toContain("flex-wrap: nowrap;");
    expect(navLess).toContain("max-height: 70vh;");
    expect(navLess).toContain("z-index: 65;");
    expect(navLess).toContain('&[aria-expanded="true"]::after');
    expect(navLess).toContain("overflow-x: hidden;");
    expect(navLess).toContain("white-space: normal;");
    expect(navLess).toContain("max-height: calc(100dvh - 5.5rem);");
    expect(navLess).toContain("prefers-reduced-motion: reduce");
    expect(navLess).toContain(".rin-nav-label-sr");

    // Unused awayHeading label is removed from labels.ts
    const labelsSource = readFileSync(new URL("../labels.ts", import.meta.url), "utf-8");
    expect(labelsSource).not.toContain("awayHeading");

    // Inline script compiles cleanly, implements disclosure focus/viewport handling, and avoids innerHTML
    expect(() => new Function(NAV_OVERFLOW_SOURCE)).not.toThrow();
    expect(() => new Function(BODY_ENHANCE_SCRIPT)).not.toThrow();
    expect(NAV_OVERFLOW_SOURCE).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML/);
    expect(NAV_OVERFLOW_SOURCE).not.toContain('setAttribute("role","menuitem")');
    expect(NAV_OVERFLOW_SOURCE).toContain("focusin");
    expect(NAV_OVERFLOW_SOURCE).toContain("focusout");
    expect(NAV_OVERFLOW_SOURCE).toContain("returnBtn.focus()");
    expect(NAV_OVERFLOW_SOURCE).toContain("clampMenu");
    expect(BODY_ENHANCE_SCRIPT).toContain("data-rin-nav-overflow");
    expect(BODY_ENHANCE_SCRIPT).toContain("data-rin-nav-auto-slot");
  });

  test("honors iconOnly for desktop dropdown menu items and folded items while preserving mobile labels (#784)", async () => {
    const svg = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/></svg>';
    const navItems: ExtendedNavItem[] = [
      {
        label: "Mixed",
        href: "/mixed",
        children: [
          {
            label: "GitHub",
            href: "https://github.com/openRin/Rin",
            external: true,
            iconSvg: svg,
            iconOnly: true,
            tooltip: "Source Code",
          },
          {
            label: "Docs",
            href: "/docs",
            iconUrl: "https://cdn.example/docs.svg",
            iconOnly: true,
          },
          {
            label: "No Icon",
            href: "/no-icon",
            iconOnly: true,
          },
          {
            label: "Regular",
            href: "/regular",
          },
        ],
      },
      {
        label: "Icons Only",
        href: "/icons",
        children: [
          { label: "RSS", href: "/rss.xml", iconSvg: svg, iconOnly: true },
          {
            label: "Mail",
            href: "mailto:hi@example.com",
            iconUrl: "https://cdn.example/mail.svg",
            iconOnly: true,
          },
        ],
      },
      {
        label: "Folded Icon",
        href: "/folded-icon",
        folded: true,
        iconSvg: svg,
        iconOnly: true,
      },
    ];

    for (const headerLayout of ["classic", "compact"] as const) {
      const expectedVariant = headerLayout === "compact" ? "compact" : "pill";
      const site = { ...createTestSite({ headerLayout }), navItems };
      const html = await renderHtmlDocument(
        themeClassic.Layout({
          site,
          render: { origin: "https://rin.example", pathname: "/" },
        }),
      );

      const desktopNavRe =
        headerLayout === "classic"
          ? /<nav class="classic-nav-pill[^"]*"[\s\S]*?<\/nav>/
          : /<nav class="classic-nav-compact[^"]*"[\s\S]*?<\/nav>/;
      const desktopNav = html.match(desktopNavRe)?.[0] ?? "";

      const mixedMenu =
        desktopNav.match(
          new RegExp(`<div id="classic-nav-${expectedVariant}-group-0"[^>]*>[\\s\\S]*?<\\/div>`),
        )?.[0] ?? "";
      expect(mixedMenu).toContain('class="classic-nav-menu classic-shadow"');
      expect(mixedMenu).not.toContain("is-icon-only-menu");
      expect(mixedMenu).toContain('href="https://github.com/openRin/Rin"');
      expect(mixedMenu).toContain('aria-label="GitHub"');
      expect(mixedMenu).toContain('title="Source Code"');
      expect(mixedMenu).toContain('data-rin-menu-tooltip="Source Code"');
      expect(mixedMenu).toContain('class="classic-nav-menu-link is-icon-only"');
      expect(mixedMenu).toContain('<span class="rin-nav-label-sr">GitHub</span>');
      expect(mixedMenu).toContain('href="/docs"');
      expect(mixedMenu).toContain('aria-label="Docs"');
      expect(mixedMenu).toContain('title="Docs"');
      expect(mixedMenu).toContain('data-rin-menu-tooltip="Docs"');
      expect(mixedMenu).toContain('<span class="rin-nav-label-sr">Docs</span>');
      // iconOnly without an icon must fall back to visible text
      expect(mixedMenu).toMatch(
        /<a href="\/no-icon"[^>]*class="classic-nav-menu-link">No Icon<\/a>/,
      );
      expect(mixedMenu).not.toContain('aria-label="No Icon"');
      expect(mixedMenu).not.toContain("data-rin-tooltip=");

      const allIconMenu =
        desktopNav.match(
          new RegExp(`<div id="classic-nav-${expectedVariant}-group-1"[^>]*>[\\s\\S]*?<\\/div>`),
        )?.[0] ?? "";
      expect(allIconMenu).toContain('class="classic-nav-menu classic-shadow is-icon-only-menu"');
      expect(allIconMenu).toContain('aria-label="RSS"');
      expect(allIconMenu).toContain('aria-label="Mail"');

      const foldedSlot =
        desktopNav.match(/<div class="classic-nav-folded-slot">[\s\S]*?<\/div>/)?.[0] ?? "";
      expect(foldedSlot).toContain('href="/folded-icon"');
      expect(foldedSlot).toContain('class="classic-nav-menu-link is-icon-only"');
      expect(foldedSlot).toContain('<span class="rin-nav-label-sr">Folded Icon</span>');

      const mobileMenu =
        html.match(
          /<section id="classic-[^"]+-mobile-menu" class="classic-mobile-menu[^"]*"[\s\S]*?<\/section>/,
        )?.[0] ?? "";
      expect(mobileMenu).toContain("<span>GitHub</span>");
      expect(mobileMenu).toContain("<span>Docs</span>");
      expect(mobileMenu).toContain("<span>Folded Icon</span>");
      expect(mobileMenu).not.toContain("rin-nav-label-sr");
      expect(mobileMenu).not.toContain("is-icon-only");
    }

    const dropdownLess = readFileSync(
      new URL("../styles/_nav-dropdown.less", import.meta.url),
      "utf-8",
    );
    expect(dropdownLess).toContain(".classic-nav-menu-link:not(.is-icon-only) .rin-nav-label-sr");
    expect(dropdownLess).not.toMatch(/^\s*\.rin-nav-label-sr\s*\{/m);
    expect(dropdownLess).toContain("&.is-icon-only-menu");
    expect(dropdownLess).toContain("flex-wrap: wrap;");
    expect(dropdownLess).toContain("flex: 1 0 100%;");
    expect(dropdownLess).toContain("width: 2.25rem;");
    expect(dropdownLess).toContain(".classic-nav-tooltip");
    expect(dropdownLess).toContain("position: fixed;");
    expect(dropdownLess).not.toMatch(/border-left|border-inline-start/);
    expect(() => new Function(NAV_OVERFLOW_SOURCE)).not.toThrow();
    expect(NAV_OVERFLOW_SOURCE).toContain("makeMenuLink(child,true)");
    expect(NAV_OVERFLOW_SOURCE).toContain("makeMenuLink(item,false)");
    expect(NAV_OVERFLOW_SOURCE).toContain("data-rin-menu-tooltip");
    expect(NAV_OVERFLOW_SOURCE).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML/);
  });

  test("guards against white/inverted dark-mode shadows and hardcoded rgb box-shadows", () => {
    const stylesDir = resolve(import.meta.dir, "../styles");
    for (const file of readdirSync(stylesDir)) {
      if (!file.endsWith(".less")) continue;
      const content = readFileSync(resolve(stylesDir, file), "utf8");
      for (const match of content.matchAll(/box-shadow\s*:\s*([^;]+);/gi)) {
        const val = match[1] ?? "";
        expect(val).not.toContain("--classic-border-rgb");
        if (file !== "_tokens-base.less") {
          expect(val).not.toMatch(/rgba?\(/i);
        }
      }
    }

    const tokensLess = readFileSync(resolve(stylesDir, "_tokens-base.less"), "utf8");
    const darkBlock =
      tokensLess.match(/&\.dark,\s*&\[data-color-mode="dark"\]\s*\{([\s\S]*?)\n {2}\}/)?.[1] ?? "";
    const requiredDarkTokens = [
      "--classic-shadow-sm",
      "--classic-shadow-md",
      "--classic-shadow-elevated",
      "--classic-shadow-pill",
      "--classic-shadow-editorial",
      "--classic-shadow-editorial-hover",
      "--classic-focus-ring",
    ];
    for (const token of requiredDarkTokens) {
      expect(darkBlock).toContain(`${token}:`);
    }
    for (const match of darkBlock.matchAll(/--classic-shadow-[a-z-]+\s*:\s*([^;]+);/gi)) {
      expect(match[1] ?? "").not.toContain("255 255 255");
    }
  });

  test("wraps global :focus-visible in :where() and suppresses double focus outlines on inputs", () => {
    const stylesDir = resolve(import.meta.dir, "../styles");
    const tokensLess = readFileSync(resolve(stylesDir, "_tokens-base.less"), "utf8");
    expect(tokensLess).toContain(":where(html.theme-classic) :where(:focus-visible)");
    expect(tokensLess).not.toMatch(/^html\.theme-classic\s+:focus-visible\s*\{/m);
    expect(tokensLess).toContain("@media (forced-colors: active)");

    const entryLess = readFileSync(resolve(stylesDir, "_entry-detail.less"), "utf8");
    expect(entryLess).toContain("rgb(var(--classic-border-rgb) / 0.42)");
    expect(entryLess).toMatch(/&:focus,\s*&:focus-visible\s*\{[^}]*outline:\s*none;/);
    expect(entryLess).toContain("@media (max-width: 640px), (pointer: coarse)");
  });
});
