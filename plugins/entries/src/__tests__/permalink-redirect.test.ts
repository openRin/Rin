import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { BLOG_SETTING_KEYS } from "@openrin/blog-core/contracts";
import { createKernel } from "@openrin/plugin-kernel";
import type { SsrPageDefinition, SsrRegistryService } from "@openrin/plugin-kernel/ssr";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import { entriesSsrPlugin } from "../ssr.tsx";

function setupPermalinkDb(format: string) {
  const sqlite = new Database(":memory:");
  for (const file of [
    "../../../../migrations/0000_init.sql",
    "../../../../migrations/0001_moment_translations.sql",
    "../../../../migrations/0002_entry_translation_order.sql",
    "../../../../migrations/0011_entry_password.sql",
    "../../../../migrations/0012_entry_pinned_at.sql",
  ]) {
    sqlite.exec(readFileSync(resolve(import.meta.dir, file), "utf8"));
  }
  const now = "2026-04-19T08:30:00.000Z";
  sqlite
    .prepare(
      "INSERT INTO users (id, username, display_name, password_hash, role, created_at, updated_at) VALUES (1, 'admin', 'Admin', 'x', 'admin', ?, ?)",
    )
    .run(now, now);
  sqlite
    .prepare(
      "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 1, ?)",
    )
    .run("site.initialized", "true", now);
  sqlite
    .prepare(
      "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 1, ?)",
    )
    .run(
      "i18n.config",
      JSON.stringify({ defaultLocale: "en", enabledLocales: ["en", "zh-CN"] }),
      now,
    );
  sqlite
    .prepare(
      "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 1, ?)",
    )
    .run(BLOG_SETTING_KEYS.ENTRIES_CONFIG, JSON.stringify({ postPermalinkFormat: format }), now);
  sqlite
    .prepare(
      "INSERT INTO entries (id, slug, type, status, listed, pinned, author_id, published_at, created_at, updated_at) VALUES (42, 'hello-rin', 'post', 'published', 1, 0, 1, ?, ?, ?)",
    )
    .run(now, now, now);
  sqlite
    .prepare(
      "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, plain_text, render_mode, updated_at) VALUES (42, 'en', 'Hello Rin', 'Summary', 'Body', '<p>Body</p>', 'Body', 'edge-fallback', ?)",
    )
    .run(now);
  sqlite
    .prepare(
      "INSERT INTO entries (id, slug, type, status, listed, pinned, author_id, published_at, created_at, updated_at) VALUES (43, '你好世界', 'post', 'published', 1, 0, 1, ?, ?, ?)",
    )
    .run(now, now, now);
  sqlite
    .prepare(
      "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, plain_text, render_mode, updated_at) VALUES (43, 'zh-CN', '你好世界', '摘要', '正文', '<p>正文</p>', '正文', 'edge-fallback', ?)",
    )
    .run(now);
  return createSqliteD1Mock(sqlite);
}

function getDetailPage(): SsrPageDefinition<unknown> {
  const kernel = createKernel();
  let detail: SsrPageDefinition<unknown> | null = null;
  const registry: SsrRegistryService = {
    addPage(def) {
      if (def.id === "entries:detail") detail = def as SsrPageDefinition<unknown>;
      return () => {};
    },
    addSlot: () => () => {},
    addNavItem: () => () => {},
    addLiveFragment: () => () => {},
    registerEnhancerTrigger: () => () => {},
    addProseEmbed: () => () => {},
    extendPageBatch: () => () => {},
  };
  kernel.provide("ssr", registry);
  entriesSsrPlugin.apply(
    {
      require: () => registry,
      onDispose: () => {},
      inject: () => {},
      on: () => {},
    } as never,
    {} as never,
  );
  if (!detail) throw new Error("entries:detail page not registered");
  return detail;
}

describe("entries:detail permalink presets & 301 redirect (#649)", () => {
  test("serves canonical /:year/:month/:slug and 301-redirects legacy /post/:slug preserving query string", async () => {
    const db = setupPermalinkDb("/:year/:month/:slug");
    const page = getDetailPage();

    const canonicalCtx = {
      path: "/2026/04/hello-rin",
      db: db as never,
      url: new URL("https://rin.example/2026/04/hello-rin"),
      site: {},
      preloadedSite: undefined,
      locale: "en",
    };
    const canonicalParams = page.match(canonicalCtx.path);
    expect(canonicalParams).not.toBeNull();
    const canonicalRes = await page.load(canonicalCtx, canonicalParams!);
    expect(canonicalRes).not.toBeNull();
    expect(canonicalRes?.rawResponse).toBeUndefined();

    const legacyCtx = {
      path: "/post/hello-rin",
      db: db as never,
      url: new URL("https://rin.example/post/hello-rin?ref=rss"),
      site: {},
      preloadedSite: undefined,
      locale: "en",
    };
    const legacyParams = page.match(legacyCtx.path);
    expect(legacyParams).not.toBeNull();
    const redirectRes = await page.load(legacyCtx, legacyParams!);
    expect(redirectRes?.rawResponse?.status).toBe(301);
    expect(redirectRes?.rawResponse?.headers?.Location).toBe("/2026/04/hello-rin?ref=rss");

    const missingCtx = {
      path: "/post/does-not-exist",
      db: db as never,
      url: new URL("https://rin.example/post/does-not-exist"),
      site: {},
      preloadedSite: undefined,
      locale: "en",
    };
    const missingParams = page.match(missingCtx.path);
    const missingRes = await page.load(missingCtx, missingParams!);
    expect(missingRes).toBeNull();
  });

  test("handles CJK slugs without redirect loop and encodes Location header", async () => {
    const db = setupPermalinkDb("/post/:year/:month/:slug");
    const page = getDetailPage();

    const canonicalCtx = {
      path: "/post/2026/04/%E4%BD%A0%E5%A5%BD%E4%B8%96%E7%95%8C",
      db: db as never,
      url: new URL("https://rin.example/zh-cn/post/2026/04/%E4%BD%A0%E5%A5%BD%E4%B8%96%E7%95%8C"),
      site: {},
      preloadedSite: undefined,
      locale: "zh-CN",
    };
    const canonicalParams = page.match(canonicalCtx.path);
    const canonicalRes = await page.load(canonicalCtx, canonicalParams!);
    expect(canonicalRes).not.toBeNull();
    expect(canonicalRes?.rawResponse).toBeUndefined();

    const altCtx = {
      path: "/posts/%E4%BD%A0%E5%A5%BD%E4%B8%96%E7%95%8C",
      db: db as never,
      url: new URL("https://rin.example/zh-cn/posts/%E4%BD%A0%E5%A5%BD%E4%B8%96%E7%95%8C"),
      site: {},
      preloadedSite: undefined,
      locale: "zh-CN",
    };
    const altParams = page.match(altCtx.path);
    const redirectRes = await page.load(altCtx, altParams!);
    expect(redirectRes?.rawResponse?.status).toBe(301);
    expect(redirectRes?.rawResponse?.headers?.Location).toBe(
      "/zh-cn/post/2026/04/%E4%BD%A0%E5%A5%BD%E4%B8%96%E7%95%8C",
    );
  });

  test("marks nav items pointing to alternate post permalink presets as active (#734)", () => {
    const page = getDetailPage();
    let capturedSite: {
      navItems: Array<{ label: string; href: string; active: boolean; iconSvg?: string }>;
    } | null = null;
    const mockTheme = {
      pages: {
        Entry: ({ model }: { model: { site: typeof capturedSite } }) => {
          capturedSite = model.site;
          return "ok";
        },
      },
    };
    const site = {
      locale: "en",
      defaultLocale: "en",
      navItems: [
        { label: "Home", href: "/", active: false },
        {
          label: "About",
          href: "/post/hello-rin",
          active: false,
          iconSvg: "<svg>default</svg>",
          activeIconSvg: "<svg>active</svg>",
        },
        { label: "Other", href: "/post/other-post", active: false },
        {
          label: "External",
          href: "https://example.com/post/hello-rin",
          active: false,
          external: true,
        },
      ],
    };
    page.render({
      url: new URL("https://rin.example/2026/04/hello-rin"),
      data: {
        entry: {
          id: 42,
          slug: "hello-rin",
          type: "post",
          publishedAt: "2026-04-19T08:30:00.000Z",
          updatedAt: "2026-04-19T08:30:00.000Z",
        },
        stats: { entryId: 42, pv: 0, uv: 0 },
        comments: [],
      },
      theme: mockTheme,
      site: site as never,
      render: {} as never,
      slots: {} as never,
      renderIsland: (() => null) as never,
    });

    expect(capturedSite).not.toBeNull();
    const aboutItem = capturedSite!.navItems.find((i) => i.label === "About");
    expect(aboutItem?.active).toBe(true);
    expect(aboutItem?.iconSvg).toBe("<svg>active</svg>");
    expect(capturedSite!.navItems.find((i) => i.label === "Home")?.active).toBe(false);
    expect(capturedSite!.navItems.find((i) => i.label === "Other")?.active).toBe(false);
    expect(capturedSite!.navItems.find((i) => i.label === "External")?.active).toBe(false);
  });

  test("recursively marks nested children nav items pointing to alternate post permalink presets as active", () => {
    const page = getDetailPage();
    type TestNavItem = {
      label: string;
      href: string;
      active: boolean;
      iconSvg?: string;
      activeIconSvg?: string;
      external?: boolean;
      children?: TestNavItem[];
    };
    let capturedSite: { navItems: TestNavItem[] } | null = null;
    const mockTheme = {
      pages: {
        Entry: ({ model }: { model: { site: typeof capturedSite } }) => {
          capturedSite = model.site;
          return "ok";
        },
      },
    };
    const site = {
      locale: "en",
      defaultLocale: "en",
      navItems: [
        {
          label: "Explore",
          href: "/explore",
          active: false,
          children: [
            {
              label: "Featured",
              href: "/post/hello-rin",
              active: false,
              iconSvg: "<svg>default</svg>",
              activeIconSvg: "<svg>active</svg>",
            },
            {
              label: "Nested Group",
              href: "/nested",
              active: false,
              children: [
                {
                  label: "Deep Link",
                  href: "/posts/hello-rin",
                  active: false,
                },
                {
                  label: "Deep External",
                  href: "https://example.com/post/hello-rin",
                  active: false,
                  external: true,
                },
              ],
            },
            { label: "Unrelated", href: "/post/other-post", active: false },
          ],
        },
      ],
    };
    page.render({
      url: new URL("https://rin.example/2026/04/hello-rin"),
      data: {
        entry: {
          id: 42,
          slug: "hello-rin",
          type: "post",
          publishedAt: "2026-04-19T08:30:00.000Z",
          updatedAt: "2026-04-19T08:30:00.000Z",
        },
        stats: { entryId: 42, pv: 0, uv: 0 },
        comments: [],
      },
      theme: mockTheme,
      site: site as never,
      render: {} as never,
      slots: {} as never,
      renderIsland: (() => null) as never,
    });

    const explore = capturedSite!.navItems[0]!;
    expect(explore.active).toBe(false);
    const featured = explore.children!.find((c) => c.label === "Featured");
    expect(featured?.active).toBe(true);
    expect(featured?.iconSvg).toBe("<svg>active</svg>");
    const nested = explore.children!.find((c) => c.label === "Nested Group")!;
    expect(nested.children!.find((c) => c.label === "Deep Link")?.active).toBe(true);
    expect(nested.children!.find((c) => c.label === "Deep External")?.active).toBe(false);
    expect(explore.children!.find((c) => c.label === "Unrelated")?.active).toBe(false);
  });
});
