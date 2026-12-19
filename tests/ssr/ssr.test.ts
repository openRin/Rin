/// <reference types="bun" />
import { describe, expect, test } from "bun:test";
import type { CommentDTO } from "@openrin/blog-core/contracts";
import { loadTranslator } from "@openrin/i18n/async";
import { renderHtmlDocument } from "@openrin/jsx";
import { themeClassic } from "@openrin/theme-classic";
import { buildAssetNodes, type WebAssetManifest } from "@openrin/web-host/asset-manifest";
import { createIslandTracker } from "@openrin/web-host/ssr";
import { BUNDLED_FEATURE_MANIFESTS } from "../../.rin/generated/feature-manifests.ts";
import { BUNDLED_SERVER_PLUGINS, FORCED_MODULE_IDS } from "../../.rin/generated/server-plugins.ts";
import {
  BUNDLED_SSR_PLUGINS,
  BUNDLED_THEME_METADATA_LIST,
  BUNDLED_THEMES,
} from "../../.rin/generated/ssr-plugins.ts";
import { createTestSsrHost } from "../../node_modules/@openrin/web-host/lib/ssr-kernel.js";
import { setWorkerAppConfig } from "../../node_modules/@openrin/web-host/runtime-config.js";
import { renderThemeRoute } from "../../node_modules/@openrin/web-host/ssr/page-registry.js";
import { StaticComments } from "../../plugins/comments/src/ssr/StaticComments.tsx";

setWorkerAppConfig({
  themes: BUNDLED_THEMES,
  themeMetadata: BUNDLED_THEME_METADATA_LIST,
  serverPlugins: BUNDLED_SERVER_PLUGINS,
  ssrPlugins: BUNDLED_SSR_PLUGINS,
  featureManifests: BUNDLED_FEATURE_MANIFESTS,
  forcedModuleIds: FORCED_MODULE_IDS,
  aotDispatch: { routes: [], prefixRoutes: [] },
});

const manifest: WebAssetManifest = {
  mode: "prod",
  baseCss: "/base.css",
  themeCss: { classic: "/classic.css", custom: "/custom.css" },
  islandsEntry: "/islands.js",
  enhancerEntry: "/enhancer.js",
  enhancerPreloads: ["/enhancer.js", "/shared.js"],
  islandsPreloads: ["/islands.js", "/shared.js"],
  islandPreloads: {
    Search: ["/search.js", "/vue.js"],
    Comments: ["/comments.js", "/vue.js"],
    FriendApply: ["/apply.js"],
  },
};

describe("buildAssetNodes", () => {
  test("static production pages have no module scripts or preloads", async () => {
    const { headAssets, bodyEndAssets } = buildAssetNodes(manifest, "classic", new Set(), false);
    expect(bodyEndAssets).toBeNull();
    const html = await renderHtmlDocument([headAssets, bodyEndAssets]);
    expect(html).not.toContain("<script");
    expect(html).not.toContain("modulepreload");
  });

  test("enhancing prose or recording visits preloads only the enhancer graph", async () => {
    const { headAssets, bodyEndAssets } = buildAssetNodes(manifest, "classic", new Set(), true);
    const html = await renderHtmlDocument([headAssets, bodyEndAssets]);
    expect(html).toContain(
      '<script type="module" data-cfasync="false" src="/enhancer.js"></script>',
    );
    expect(html).toContain('rel="modulepreload" href="/enhancer.js"');
    expect(html).not.toContain("/islands.js");
    expect(html).not.toContain("/search.js");
  });

  test("islands boot without eagerly preloading lazy island chunks", async () => {
    const { headAssets, bodyEndAssets } = buildAssetNodes(
      manifest,
      "custom",
      new Set(["Search"]),
      false,
    );
    const head = await renderHtmlDocument(headAssets);
    expect(head).toContain('rel="modulepreload" href="/islands.js"');
    expect(head).not.toContain("/search.js");
    expect(head).not.toContain("/comments.js");
    expect(head).not.toContain("/apply.js");
    const body = await renderHtmlDocument(bodyEndAssets);
    expect(body).toContain(
      '<script type="module" data-cfasync="false" src="/islands.js"></script>',
    );
    expect(body).not.toContain("/enhancer.js");
  });

  test("enhancer and islands deduplicate shared preloads and boot in order", async () => {
    const { headAssets, bodyEndAssets } = buildAssetNodes(
      manifest,
      "classic",
      new Set(["Search", "Comments"]),
      true,
    );
    const head = await renderHtmlDocument(headAssets);
    expect(head.match(/href="\/shared.js"/g)).toHaveLength(1);
    const body = await renderHtmlDocument(bodyEndAssets);
    expect(body).toMatch(/enhancer\.js.*islands\.js/);
  });

  test("only the active theme stylesheet accompanies the base stylesheet", async () => {
    for (const theme of ["classic", "custom"]) {
      const { headAssets } = buildAssetNodes(manifest, theme, new Set(), false);
      const html = await renderHtmlDocument(headAssets);
      expect(html).toContain('rel="stylesheet" href="/base.css"');
      expect(html).toContain(`rel="stylesheet" href="/${theme}.css"`);
      expect(html.match(/rel="stylesheet"/g)).toHaveLength(2);
    }
  });

  test("Vite's client is included in development", async () => {
    const { headAssets } = buildAssetNodes(
      { ...manifest, mode: "dev" },
      "classic",
      new Set(),
      false,
    );
    expect(await renderHtmlDocument(headAssets)).toContain("http://localhost:5173/@vite/client");
  });
});

test("island props stay inside their attribute and round trip through JSON", async () => {
  const { renderIsland, used } = createIslandTracker();
  const props = { initialQuery: '"></script><script>alert("x")</script>&' };
  const html = await renderHtmlDocument(
    renderIsland({ name: "Search", props, fallback: "Loading" }),
  );
  expect(used).toEqual(new Set(["Search"]));
  expect(html).toContain('data-hydrate="load"');
  expect(html).toContain(">Loading</div>");
  expect(html).not.toContain("</script>");
  expect(html).toContain("\\u003c/script\\u003e");
  const attribute = html.match(/data-props="([^"]*)"/)?.[1];
  expect(JSON.parse(attribute?.replaceAll("&quot;", '"') ?? "null")).toEqual(props);
});

function comment(id: number, parentId: number | null): CommentDTO {
  return {
    id,
    parentId,
    entryId: 42,
    authorName: "Reader",
    authorAvatar: null,
    authorWebsite: null,
    isRegisteredUser: false,
    content: `<reply ${id}>`,
    status: "approved",
    createdAt: "2026-01-01T12:00:00Z",
  };
}

test("StaticComments nests replies inside parent card, stops cyclic ancestry and registers the visible form", async () => {
  const { used, renderIsland } = createIslandTracker();
  const node = StaticComments({
    entryId: 42,
    locale: "en",
    t: await loadTranslator("en"),
    renderIsland,
    comments: [
      comment(1, null),
      comment(2, 1),
      comment(5, 2),
      comment(1, 2),
      comment(3, 99),
      comment(4, 4),
    ],
  });
  expect(used.has("Comments")).toBe(true);
  const html = await renderHtmlDocument(node);
  expect(html).toContain('data-rin-island="Comments" data-hydrate="visible"');
  expect(html).toMatch(
    /id="comment-3".*?id="comment-1"[^>]*><article class="rin-comment-card"[^>]*>.*?<ol[^>]*class="rin-comment-replies"[^>]*>.*?id="comment-2"[^>]*class="rin-comment-item rin-comment-reply-item"[^>]*><article class="rin-comment-reply">.*?<ol[^>]*class="rin-comment-replies rin-comment-replies-flat"[^>]*>.*?id="comment-5".*?<\/ol><\/li><\/ol><\/article><\/li>/s,
  );
  expect(html.match(/id="comment-1"/g)).toHaveLength(1);
  expect(html).not.toContain('id="comment-4"');
  expect(html).toContain("&lt;reply 2&gt;");
  expect(html).toContain("&lt;reply 5&gt;");
});

test("entry page omits empty classic-panel when comments are disabled while keeping prose-enhance marker", async () => {
  const t = await loadTranslator("en");
  const buildRoute = async (commentsEnabled: boolean) => {
    const modules = {
      tags: false,
      comments: commentsEnabled,
      search: false,
      moments: false,
      friends: false,
      analytics: false,
      "analytics-insights": false,
      "ai-summary": false,
      importer: false,
      notifications: true,
      mcp: false,
    };
    const ssrHost = createTestSsrHost();
    await ssrHost.reconcile(modules);
    const siteViewModel = {
      initialized: true,
      embeddedAdminEnabled: true,
      siteName: "Rin",
      siteDescription: "",
      siteAvatar: "",
      locale: "en" as const,
      defaultLocale: "en" as const,
      enabledLocales: ["en" as const],
      localeLinks: [],
      modules,
      themeSettings: {},
      navItems: [],
      t,
    };
    const entryDetailDef = ssrHost.getPage("entries:detail")!;
    const entryModel = {
      site: siteViewModel,
      entry: {
        id: 1,
        slug: "hello",
        type: "post" as const,
        status: "published" as const,
        pinned: false,
        listed: true,
        coverImage: null,
        publishedAt: "2026-12-15T00:00:00Z",
        updatedAt: "2026-12-15T00:00:00Z",
        author: { id: 1, username: "admin", displayName: "Admin", avatarUrl: null },
        tags: [],
        locale: "en" as const,
        requestedLocale: "en" as const,
        isFallbackLocale: false,
        availableLocales: ["en" as const],
        title: "Hello",
        summary: "",
        aiSummary: null,
        readingTimeMinutes: 1,
        contentMd: "```ts\nconst a = 1;\n```",
        renderedHtml: "<pre><code>const a = 1;</code></pre>",
        toc: [],
        features: { hasCode: true, hasImages: true, hasMath: false, hasMermaid: false },
        renderVersion: 1,
        renderMode: "browser-full" as const,
      },
      comments: [],
      stats: { entryId: 1, pv: 0, uv: 0 },
    };
    return {
      mode: "plugin" as const,
      site: {
        initialized: true,
        siteName: "Rin",
        siteDescription: "",
        siteAvatar: "",
        activeThemeId: "classic",
        themeSettings: {},
        i18n: {
          defaultLocale: "en" as const,
          enabledLocales: ["en" as const],
          localePrefixMode: "prefix-except-default" as const,
          showUntranslatedInList: true,
        },
        modules,
        cacheEpoch: 1,
        pageSize: 10,
      },
      siteViewModel,
      resolvedLocale: {
        locale: "en" as const,
        strippedPath: "/posts/hello",
        hasPrefix: false,
        isDefault: true,
      },
      theme: themeClassic,
      ssrHost,
      pluginPage: {
        def: entryDetailDef,
        loaded: {
          data: entryModel,
          slotModel: entryModel,
        },
      },
    };
  };

  const disabledHtml = await renderHtmlDocument(
    renderThemeRoute(new URL("https://rin.example/posts/hello"), await buildRoute(false)),
  );
  expect(disabledHtml).toContain("data-rin-prose-enhance");
  expect(disabledHtml).not.toContain('class="classic-panel"');

  const enabledHtml = await renderHtmlDocument(
    renderThemeRoute(new URL("https://rin.example/posts/hello"), await buildRoute(true)),
  );
  expect(enabledHtml).toContain('class="classic-panel"');
  expect(enabledHtml).toContain('data-rin-island="Comments"');
});

test("moments page with images emits prose-enhance marker for lightbox", async () => {
  const t = await loadTranslator("en");
  const modules = {
    tags: false,
    comments: false,
    search: false,
    moments: true,
    friends: false,
    analytics: false,
    "analytics-insights": false,
    "ai-summary": false,
    importer: false,
    notifications: true,
    mcp: false,
  };
  const ssrHost = createTestSsrHost();
  await ssrHost.reconcile(modules);
  const siteViewModel = {
    siteName: "Rin",
    siteDescription: "Blog",
    siteAvatar: "",
    siteFavicon: "",
    footerHtml: "",
    initialized: true,
    embeddedAdminEnabled: true,
    locale: "en" as const,
    defaultLocale: "en" as const,
    enabledLocales: ["en" as const],
    localeLinks: [],
    navItems: [],
    themeSettings: {},
    modules,
    t,
  };

  const mockMomentsBatch = {
    localizeMoments: () => ({
      items: [
        {
          id: 1,
          authorId: 1,
          authorName: "Admin",
          authorAvatar: null,
          contentMd: "Photo",
          renderedHtml: "<p>Photo</p>",
          media: ["/blob/uploads/pic.png"],
          createdAt: "2026-12-16T00:00:00Z",
          updatedAt: "2026-12-16T00:00:00Z",
        },
      ],
      total: 1,
    }),
  };

  const matched = await ssrHost.matchAndLoadPage(
    "/moments",
    new URL("https://rin.example/moments"),
    {
      prepare: () => ({ bind: () => ({ all: async () => ({ results: [] }) }) }),
      batch: async () => [{ results: [] }, { results: [] }],
    } as unknown as D1Database,
    siteViewModel as unknown as Record<string, unknown>,
  );
  expect(matched).not.toBeNull();

  const html = await renderHtmlDocument(
    renderThemeRoute(new URL("https://rin.example/moments"), {
      mode: "plugin",
      site: {
        siteName: "Rin",
        siteDescription: "Blog",
        siteAvatar: "",
        siteFavicon: "",
        footerHtml: "",
        initialized: true,
        activeThemeId: "classic",
        themeSettings: {},
        i18n: {
          defaultLocale: "en" as const,
          enabledLocales: ["en" as const],
          showUntranslatedInList: true,
        },
        modules,
        cacheEpoch: 1,
        pageSize: 10,
      },
      siteViewModel,
      resolvedLocale: {
        locale: "en" as const,
        strippedPath: "/moments",
        hasPrefix: false,
        isDefault: true,
      },
      theme: themeClassic,
      ssrHost,
      pluginPage: {
        def: matched!.def,
        loaded: { data: mockMomentsBatch },
      },
    }),
  );
  expect(html).toContain("data-rin-prose-enhance");
  expect(html).toContain("data-rin-lightbox-target");
});

test("entry page with analytics disabled and analytics-insights enabled still emits rin-visit-path", async () => {
  const t = await loadTranslator("en");
  const modules = {
    tags: false,
    comments: false,
    search: false,
    moments: false,
    friends: false,
    analytics: false,
    "analytics-insights": true,
    "ai-summary": false,
    importer: false,
    notifications: true,
    mcp: false,
  };
  const ssrHost = createTestSsrHost();
  await ssrHost.reconcile(modules);
  const siteViewModel = {
    initialized: true,
    embeddedAdminEnabled: true,
    siteName: "Rin",
    siteDescription: "",
    siteAvatar: "",
    locale: "en" as const,
    defaultLocale: "en" as const,
    enabledLocales: ["en" as const],
    localeLinks: [],
    modules,
    themeSettings: {},
    navItems: [],
    t,
  };

  const entryDetailDef = ssrHost.getPage("entries:detail")!;
  const visitEntryModel = {
    site: siteViewModel,
    entry: {
      id: 1,
      slug: "hello",
      type: "post" as const,
      status: "published" as const,
      pinned: false,
      listed: true,
      coverImage: null,
      publishedAt: "2026-12-15T00:00:00Z",
      updatedAt: "2026-12-15T00:00:00Z",
      author: { id: 1, username: "admin", displayName: "Admin", avatarUrl: null },
      tags: [],
      locale: "en" as const,
      requestedLocale: "en" as const,
      isFallbackLocale: false,
      availableLocales: ["en" as const],
      title: "Hello",
      summary: "",
      aiSummary: null,
      readingTimeMinutes: 1,
      contentMd: "Hello",
      renderedHtml: "<p>Hello</p>",
      toc: [],
      features: { hasCode: false, hasImages: false, hasMath: false, hasMermaid: false },
      renderVersion: 1,
      renderMode: "browser-full" as const,
    },
    comments: [],
    stats: { entryId: 1, pv: 0, uv: 0 },
  };
  const html = await renderHtmlDocument(
    renderThemeRoute(new URL("https://rin.example/post/hello"), {
      mode: "plugin",
      site: {
        initialized: true,
        siteName: "Rin",
        siteDescription: "",
        siteAvatar: "",
        activeThemeId: "classic",
        themeSettings: {},
        i18n: {
          defaultLocale: "en" as const,
          enabledLocales: ["en" as const],
          showUntranslatedInList: true,
        },
        modules,
        cacheEpoch: 1,
        pageSize: 10,
      },
      siteViewModel,
      resolvedLocale: {
        locale: "en" as const,
        strippedPath: "/post/hello",
        hasPrefix: false,
        isDefault: true,
      },
      theme: themeClassic,
      ssrHost,
      pluginPage: {
        def: entryDetailDef,
        loaded: {
          data: visitEntryModel,
          slotModel: visitEntryModel,
        },
      },
    }),
  );

  expect(html).toContain(
    '<meta name="rin-beacon-url" content="/api/v1/analytics/visit" /><meta name="rin-beacon-payload" content="{&quot;path&quot;:&quot;/post/hello&quot;}" />',
  );
  expect(html).toContain('data-cfasync="false"');
  expect(html).not.toContain("data-rin-beacon-url");
});

test("plugin pages using renderIsland emit islands-boot script in rendered HTML", async () => {
  const t = await loadTranslator("en");
  const modules = {
    tags: false,
    comments: false,
    search: true,
    moments: false,
    friends: true,
    analytics: false,
    "analytics-insights": false,
    "ai-summary": false,
    importer: false,
    notifications: true,
    mcp: false,
  };
  const ssrHost = createTestSsrHost();
  await ssrHost.reconcile(modules);
  const siteViewModel = {
    siteName: "Rin",
    siteDescription: "Blog",
    siteAvatar: "",
    siteFavicon: "",
    footerHtml: "",
    initialized: true,
    embeddedAdminEnabled: true,
    locale: "en" as const,
    defaultLocale: "en" as const,
    enabledLocales: ["en" as const],
    localeLinks: [],
    navItems: [],
    themeSettings: {},
    modules,
    t,
  };
  const baseSite = {
    siteName: "Rin",
    siteDescription: "Blog",
    siteAvatar: "",
    siteFavicon: "",
    footerHtml: "",
    initialized: true,
    activeThemeId: "classic",
    themeSettings: {},
    i18n: {
      defaultLocale: "en" as const,
      enabledLocales: ["en" as const],
      showUntranslatedInList: true,
    },
    modules,
    cacheEpoch: 1,
    pageSize: 10,
  };

  const mockDb = {
    prepare: () => ({ bind: () => ({ all: async () => ({ results: [] }) }) }),
    batch: async () => [{ results: [] }],
  } as unknown as D1Database;

  const searchMatched = await ssrHost.matchAndLoadPage(
    "/search",
    new URL("https://rin.example/search?q=rin"),
    mockDb,
    siteViewModel as unknown as Record<string, unknown>,
  );
  expect(searchMatched).not.toBeNull();

  const searchHtml = await renderHtmlDocument(
    renderThemeRoute(new URL("https://rin.example/search?q=rin"), {
      mode: "plugin",
      site: baseSite,
      siteViewModel,
      resolvedLocale: {
        locale: "en" as const,
        strippedPath: "/search",
        hasPrefix: false,
        isDefault: true,
      },
      theme: themeClassic,
      ssrHost,
      pluginPage: searchMatched!,
    }),
  );
  expect(searchHtml).toContain('data-rin-island="Search"');
  expect(searchHtml).toContain("islands-boot.ts");

  const friendsMatched = await ssrHost.matchAndLoadPage(
    "/friends",
    new URL("https://rin.example/friends"),
    mockDb,
    siteViewModel as unknown as Record<string, unknown>,
  );
  expect(friendsMatched).not.toBeNull();

  const friendsHtml = await renderHtmlDocument(
    renderThemeRoute(new URL("https://rin.example/friends"), {
      mode: "plugin",
      site: baseSite,
      siteViewModel,
      resolvedLocale: {
        locale: "en" as const,
        strippedPath: "/friends",
        hasPrefix: false,
        isDefault: true,
      },
      theme: themeClassic,
      ssrHost,
      pluginPage: friendsMatched!,
    }),
  );
  expect(friendsHtml).toContain('data-rin-island="FriendApply"');
  expect(friendsHtml).toContain("islands-boot.ts");
});

test("entry page emits lazy enhancer markers for math and mermaid without external CDN links, and skips enhancer for plain text", async () => {
  const t = await loadTranslator("en");
  const modules = {
    tags: false,
    comments: false,
    search: false,
    moments: false,
    friends: false,
    analytics: false,
    "analytics-insights": false,
    "ai-summary": false,
    importer: false,
    notifications: true,
    mcp: false,
  };
  const ssrHost = createTestSsrHost();
  await ssrHost.reconcile(modules);
  const siteViewModel = {
    initialized: true,
    embeddedAdminEnabled: true,
    siteName: "Rin",
    siteDescription: "",
    siteAvatar: "",
    locale: "en" as const,
    defaultLocale: "en" as const,
    enabledLocales: ["en" as const],
    localeLinks: [],
    modules,
    themeSettings: {},
    navItems: [],
    t,
  };
  const entryDetailDef = ssrHost.getPage("entries:detail")!;
  const makeEntryRoute = (overrides: Record<string, unknown>) => {
    const model = {
      site: siteViewModel,
      entry: {
        id: 1,
        slug: "test",
        type: "post" as const,
        status: "published" as const,
        pinned: false,
        listed: true,
        coverImage: null,
        publishedAt: "2026-12-15T00:00:00Z",
        updatedAt: "2026-12-15T00:00:00Z",
        author: { id: 1, username: "admin", displayName: "Admin", avatarUrl: null },
        tags: [],
        locale: "en" as const,
        requestedLocale: "en" as const,
        isFallbackLocale: false,
        availableLocales: ["en" as const],
        title: "Test",
        summary: "",
        aiSummary: null,
        readingTimeMinutes: 1,
        contentMd: "Hello",
        renderedHtml: "<p>Hello</p>",
        toc: [],
        features: { hasCode: false, hasImages: false, hasMath: false, hasMermaid: false },
        renderVersion: 3,
        renderMode: "edge-fallback" as const,
        ...overrides,
      },
      comments: [],
      stats: { entryId: 1, pv: 0, uv: 0 },
    };
    return {
      mode: "plugin" as const,
      site: {
        initialized: true,
        siteName: "Rin",
        siteDescription: "",
        siteAvatar: "",
        activeThemeId: "classic",
        themeSettings: {},
        i18n: {
          defaultLocale: "en" as const,
          enabledLocales: ["en" as const],
          showUntranslatedInList: true,
        },
        modules,
        cacheEpoch: 1,
        pageSize: 10,
      },
      siteViewModel,
      resolvedLocale: {
        locale: "en" as const,
        strippedPath: "/post/test",
        hasPrefix: false,
        isDefault: true,
      },
      theme: themeClassic,
      ssrHost,
      pluginPage: {
        def: entryDetailDef,
        loaded: {
          data: model,
          slotModel: model,
        },
      },
    };
  };

  const mathMermaidHtml = await renderHtmlDocument(
    renderThemeRoute(
      new URL("https://rin.example/post/test"),
      makeEntryRoute({
        renderedHtml:
          '<p><span class="rin-math-inline" data-rin-math="inline">x^2</span></p><pre data-language="mermaid"><code>graph TD; A--&gt;B;</code></pre>',
        features: { hasCode: true, hasImages: false, hasMath: true, hasMermaid: true },
      }),
    ),
  );
  expect(mathMermaidHtml).toContain("data-has-math");
  expect(mathMermaidHtml).toContain("data-has-mermaid");
  expect(mathMermaidHtml).toContain("enhancer.ts");
  expect(mathMermaidHtml).not.toContain("cdn.jsdelivr.net");

  const plainHtml = await renderHtmlDocument(
    renderThemeRoute(new URL("https://rin.example/post/test"), makeEntryRoute({})),
  );
  expect(plainHtml).not.toContain("data-rin-prose-enhance");
  expect(plainHtml).not.toContain("enhancer.ts");
});
