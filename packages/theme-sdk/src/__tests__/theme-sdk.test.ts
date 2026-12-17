import { describe, expect, test } from "bun:test";
import type { PublicSiteConfig, ThemeMetadata, ThemeSettingsSchema } from "@openrin/contracts";
import { createTranslator } from "@openrin/i18n";
import {
  buildThemeLocaleLinks,
  buildThemeNavItems,
  cx,
  defineTheme,
  escapeJsonForHtml,
  InlineScript,
  InlineStyle,
  RawHtml,
  RinEmptyState,
  renderHtmlDocument,
  resolveActiveTheme,
  resolveThemeSettings,
  toThemeMetadata,
} from "../index.ts";
import { jsx, raw } from "../jsx-runtime.ts";

describe("@openrin/theme-sdk", () => {
  test("defineTheme preserves metadata, assets and typed pages", () => {
    const metadata: ThemeMetadata = {
      id: "sample",
      name: "Sample",
      version: "1.0.0",
      description: "Sample theme",
      settingsSchema: [],
    };

    const theme = defineTheme({
      ...metadata,
      assets: { stylesheets: ["/sample.css"] },
      Layout: ({ children }) => children ?? null,
      pages: {
        Home: ({ model, slots }) => [model.total, slots.headerActions],
        Entry: ({ slots }) => [slots.entryMeta, slots.afterContent],
        Archive: ({ model }) => model.groups.length,
        Tags: ({ model }) => model.tags.length,
        TagDetail: ({ model }) => model.tagName,
        Moments: ({ model }) => model.moments.length,
        Friends: ({ slots }) => slots.friendApply,
        Search: ({ model, slots }) => [model.initialQuery, slots.searchIsland],
        NotFound: ({ render }) => render.pathname,
      },
    });
    expect(defineTheme(theme)).toBe(theme);
    expect(theme.assets?.stylesheets).toEqual(["/sample.css"]);
    expect(toThemeMetadata(theme)).toEqual(metadata);
  });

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
        tags: true,
        comments: true,
        search: true,
        moments: false,
        friends: true,
        analytics: true,
        "analytics-insights": true,
        "ai-summary": false,
        importer: true,
        notifications: true,
        mcp: true,
      },
      cacheEpoch: 1,
      pageSize: 10,
      navPages: [
        { slug: "about", titles: { "zh-CN": "关于", en: "About" }, defaultTitle: "关于" },
        { slug: "friends", titles: { en: "Dup Friends" }, defaultTitle: "Dup Friends" },
      ],
    };

    const pluginNav = [{ label: "Friends", path: "/friends" }];
    const nav = buildThemeNavItems(site, "en", "/friends", createTranslator("en"), pluginNav);
    expect(nav.some((n) => n.href.includes("/moments"))).toBe(false);
    expect(nav.find((n) => n.href === "/en/friends")?.active).toBe(true);
    expect(nav.find((n) => n.href === "/en/about")?.label).toBe("About");
    expect(nav.filter((n) => n.href === "/en/friends")).toHaveLength(1);

    const zhNav = buildThemeNavItems(site, "zh-CN", "/about", createTranslator("zh-CN"), pluginNav);
    const aboutItem = zhNav.find((n) => n.href === "/about");
    expect(aboutItem?.label).toBe("关于");
    expect(aboutItem?.active).toBe(true);

    const links = buildThemeLocaleLinks(site, "en", "/friends");
    expect(links.find((l) => l.locale === "zh-CN")?.href).toBe("/friends");
    expect(links.find((l) => l.locale === "en")?.href).toBe("/en/friends");

    const page2Nav = buildThemeNavItems(site, "en", "/page/2", createTranslator("en"), pluginNav);
    expect(page2Nav.find((n) => n.href === "/en/")?.active).toBe(true);
  });
});

describe("Hono SSR helpers", () => {
  test("jsx-runtime escapes untrusted text, handles void tags, boolean/aria attrs, style objects, and Fragment", () => {
    const node = jsx("div", {
      className: "card",
      disabled: true,
      "aria-hidden": true,
      style: { fontSize: "14px", backgroundColor: "red" },
      children: [
        jsx("img", { src: "/a.png", alt: "<hi>" }),
        jsx("span", { children: "<script>alert(1)</script>" }),
        raw("<b>trusted</b>"),
      ],
    });
    const html = renderHtmlDocument(node);
    expect(html).toContain(
      '<div class="card" disabled aria-hidden="true" style="font-size:14px;background-color:red">',
    );
    expect(html).toContain('<img src="/a.png" alt="&lt;hi&gt;"/>');
    expect(html).toContain("<span>&lt;script&gt;alert(1)&lt;/script&gt;</span>");
    expect(html).toContain("<b>trusted</b>");
  });

  test("cx joins classes in order and skips empty and disabled inputs", () => {
    expect(cx("base", false, "", null, "active", undefined)).toBe("base active");
    expect(cx()).toBe("");
  });

  test("escapeJsonForHtml prevents script breakouts and round-trips the original data", () => {
    const data = { text: "</script><>&\u2028\u2029" };
    const json = escapeJsonForHtml(data);
    expect(json).toBe('{"text":"\\u003c/script\\u003e\\u003c\\u003e\\u0026\\u2028\\u2029"}');
    expect(JSON.parse(json)).toEqual(data);
    expect(escapeJsonForHtml(undefined)).toBe("null");
  });

  test("InlineScript and InlineStyle preserve code verbatim", async () => {
    const code = 'if (x < 2 && y > 0) log("ok");';
    const css = '.card > span::before { content: "<&>"; }';
    expect(await renderHtmlDocument([InlineScript({ code }), InlineStyle({ css })])).toBe(
      `<!doctype html>\n<script data-cfasync="false">${code}</script><style>${css}</style>`,
    );
  });

  test("RawHtml preserves trusted markup and an existing doctype", async () => {
    const html = "<!DOCTYPE html>\n<html><body><strong>Rin</strong></body></html>";
    expect(await renderHtmlDocument(RawHtml({ html }))).toBe(html);
  });

  test("renderHtmlDocument adds a doctype and escapes untrusted text", () => {
    const text = "<script>bad()</script> &";
    const escaped = "&lt;script&gt;bad()&lt;/script&gt; &amp;";
    expect(renderHtmlDocument(text)).toBe(`<!doctype html>\n${escaped}`);
    expect(renderHtmlDocument(jsx("p", { children: text }))).toBe(
      `<!doctype html>\n<p>${escaped}</p>`,
    );
  });

  test("renderHtmlDocument renders nested children and distinguishes raw markup from text", () => {
    const body = jsx("body", { children: [["<text>"], RawHtml({ html: "<hr>" })] });
    expect(renderHtmlDocument(body)).toBe("<!doctype html>\n<body>&lt;text&gt;<hr></body>");
    expect(renderHtmlDocument("<text>")).toBe("<!doctype html>\n&lt;text&gt;");
  });

  test("RinEmptyState renders escaped text and an optional action", () => {
    const state = RinEmptyState({
      title: "No <posts>",
      description: "Try A & B",
      action: jsx("a", { href: "/", children: "Home" }),
    });
    const markup = renderHtmlDocument(state);
    expect(markup).toContain("rin-empty-state");
    expect(markup).toContain("No &lt;posts&gt;</h3>");
    expect(markup).toContain("Try A &amp; B</p>");
    expect(markup).toContain('<div class="rin-empty-action"><a href="/">Home</a></div>');

    const minimal = renderHtmlDocument(RinEmptyState({ title: "Empty" }));
    expect(minimal).toContain("Empty</h3></div>");
  });
});
