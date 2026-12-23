import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { BUNDLED_MIGRATIONS } from "@openrin/db/migrations";
import { renderNode } from "@openrin/jsx";
import {
  PROSE_EMBEDS_EXTRAS_KEY,
  type SsrLiveFragmentDefinition,
  type SsrNavItemProvider,
  type SsrPageDefinition,
  type SsrSlotProvider,
} from "@openrin/plugin-kernel/ssr";
import { BUNDLED_PLUGIN_MIGRATIONS } from "../../../../.rin/generated/plugin-migrations.ts";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import entriesSsrPlugin from "../ssr.tsx";

interface CapturedSsr {
  navItems: Array<{ factory: SsrNavItemProvider; order?: number }>;
  slots: Array<{ name: string; renderer: SsrSlotProvider }>;
  pages: Map<string, SsrPageDefinition>;
  liveFragments: Map<string, SsrLiveFragmentDefinition>;
  disposers: Array<() => void>;
}

function captureEntriesSsr(): CapturedSsr {
  const navItems: CapturedSsr["navItems"] = [];
  const slots: CapturedSsr["slots"] = [];
  const pages = new Map<string, SsrPageDefinition>();
  const liveFragments = new Map<string, SsrLiveFragmentDefinition>();
  const disposers: Array<() => void> = [];

  const mockSsr = {
    addNavItem(factory: SsrNavItemProvider, opts?: { order?: number }) {
      const item = { factory, order: opts?.order };
      navItems.push(item);
      return () => {
        const idx = navItems.indexOf(item);
        if (idx >= 0) navItems.splice(idx, 1);
      };
    },
    addSlot(name: string, renderer: SsrSlotProvider) {
      const entry = { name, renderer };
      slots.push(entry);
      return () => {
        const idx = slots.indexOf(entry);
        if (idx >= 0) slots.splice(idx, 1);
      };
    },
    addPage(def: SsrPageDefinition) {
      pages.set(def.id, def);
      return () => {
        pages.delete(def.id);
      };
    },
    addLiveFragment(name: string, def: SsrLiveFragmentDefinition) {
      liveFragments.set(name, def);
      return () => {
        liveFragments.delete(name);
      };
    },
    extendPageBatch: () => () => {},
  };

  entriesSsrPlugin.apply(
    {
      require: () => mockSsr,
      service: () => undefined,
      onDispose(fn: () => void) {
        disposers.push(fn);
      },
    } as never,
    {} as never,
  );

  return { navItems, slots, pages, liveFragments, disposers };
}

function createSqliteEnv(seedSql = "") {
  const sqlite = new Database(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  for (const m of [...BUNDLED_MIGRATIONS, ...BUNDLED_PLUGIN_MIGRATIONS]) {
    sqlite.exec(m.sql);
  }
  const now = "2026-01-01T00:00:00.000Z";
  sqlite.exec(`
    INSERT INTO users (id, username, display_name, password_hash, role, status, created_at, updated_at)
    VALUES (1, 'admin', 'Admin', 'h', 'admin', 'active', '${now}', '${now}');
    INSERT OR REPLACE INTO site_settings (key, value_json, is_public, updated_at) VALUES
      ('site.initialized', 'true', 1, '${now}'),
      ('site.page_size', '2', 1, '${now}'),
      ('i18n.config', '{"defaultLocale":"en","enabledLocales":["en","zh-CN"]}', 1, '${now}');
  `);
  if (seedSql) sqlite.exec(seedSql);
  const db = createSqliteD1Mock(sqlite);
  return { sqlite, db, close: () => sqlite.close() };
}

const SAMPLE_SEED = `
  INSERT INTO entries (id, slug, type, status, author_id, listed, cover_image, published_at, updated_at) VALUES
    (1, 'alpha', 'post', 'published', 1, 1, '/blob/a.png#blurhash=LEHV6nWB2yk8pyo0adR*.7kCMdnj', '2026-02-01T00:00:00.000Z', '2026-02-01T00:00:00.000Z'),
    (2, 'beta', 'post', 'published', 1, 1, NULL, '2025-07-01T00:00:00.000Z', '2025-07-01T00:00:00.000Z'),
    (3, 'gamma', 'post', 'published', 1, 1, NULL, '2026-05-01T00:00:00.000Z', '2026-05-01T00:00:00.000Z'),
    (4, 'about', 'page', 'published', 1, 1, NULL, '2024-03-01T00:00:00.000Z', '2024-03-01T00:00:00.000Z'),
    (5, 'embed-post', 'post', 'published', 1, 1, NULL, '2026-06-01T00:00:00.000Z', '2026-06-01T00:00:00.000Z'),
    (6, 'locked-embed', 'post', 'published', 1, 1, NULL, '2026-06-02T00:00:00.000Z', '2026-06-02T00:00:00.000Z'),
    (7, 'draft-post', 'post', 'draft', 1, 1, NULL, NULL, '2026-06-03T00:00:00.000Z');
  UPDATE entries SET password_hash = 'scrypt:s:h', password_hint = 'clue' WHERE id = 6;
  INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, render_version, render_mode, plain_text, sort_order, updated_at) VALUES
    (1, 'en', 'Alpha', 's1', 'md', '<p>alpha</p>', 99, 'worker', 'alpha', 0, '2026-02-01T00:00:00.000Z'),
    (2, 'en', 'Beta', 's2', 'md', '<p>beta</p>', 99, 'worker', 'beta', 0, '2025-07-01T00:00:00.000Z'),
    (3, 'en', 'Gamma', 's3', 'md', '<p>gamma</p>', 99, 'worker', 'gamma', 0, '2026-05-01T00:00:00.000Z'),
    (4, 'en', 'About', 's4', 'md', '<p>about</p>', 99, 'worker', 'about', 0, '2024-03-01T00:00:00.000Z'),
    (5, 'en', 'Embed Post', 's5', 'md', '<div data-rin-embed="poll:p1"></div>', 99, 'worker', 'embed', 0, '2026-06-01T00:00:00.000Z'),
    (6, 'en', 'Locked', 's6', 'md', '<div data-rin-embed="poll:p1"></div>', 99, 'worker', 'locked', 0, '2026-06-02T00:00:00.000Z'),
    (7, 'en', 'Draft', 's7', 'md', '<p>draft</p>', 99, 'worker', 'draft', 0, '2026-06-03T00:00:00.000Z');
`;

function mockSite(overrides: Record<string, unknown> = {}) {
  return {
    locale: "en",
    t: (k: string) => `t:${k}`,
    navItems: [
      { label: "Home", path: "/" },
      { label: "Archive", path: "/archive" },
    ],
    ...overrides,
  };
}

describe("entriesSsrPlugin invariants (black-box)", () => {
  test("registers nav items, body:end island slot, 3 pages, site:stats fragment, and disposes cleanly", () => {
    const cap = captureEntriesSsr();
    expect(cap.navItems).toHaveLength(2);
    expect(cap.navItems[0]?.order).toBe(0);
    expect(cap.navItems[1]?.order).toBe(10);

    const homeNav = cap.navItems[0]!.factory(mockSite() as never);
    expect(homeNav?.path).toBe("/");
    expect(homeNav?.label).toBe("t:nav.home");
    const archiveNav = cap.navItems[1]!.factory(mockSite() as never);
    expect(archiveNav?.path).toBe("/archive");
    expect(archiveNav?.label).toBe("t:nav.archive");

    expect(cap.slots).toHaveLength(1);
    expect(cap.slots[0]?.name).toBe("body:end");
    const renderedIslands: Array<Record<string, unknown>> = [];
    const renderIsland = (opts: Record<string, unknown>) => {
      renderedIslands.push(opts);
      return { island: opts.name };
    };
    expect(
      cap.slots[0]!.renderer({ mode: "home", site: mockSite(), renderIsland } as never),
    ).toBeNull();
    expect(
      cap.slots[0]!.renderer({ mode: "entry", site: mockSite(), renderIsland } as never),
    ).toEqual({ island: "EntryAdminActions" } as never);
    expect(renderedIslands[0]).toEqual({
      name: "EntryAdminActions",
      hydrate: "idle",
      props: { locale: "en" },
    });

    expect([...cap.pages.keys()].sort()).toEqual([
      "entries:archive",
      "entries:detail",
      "entries:home",
    ]);
    expect(cap.pages.get("entries:home")?.priority).toBe(10);
    expect(cap.pages.get("entries:archive")?.priority).toBe(10);
    expect(cap.pages.get("entries:detail")?.priority).toBe(-100);
    expect(cap.pages.get("entries:detail")?.slots).toEqual([
      "entry:meta",
      "entry:before-content",
      "entry:after-prose",
      "entry:after-content",
    ]);

    const stats = cap.liveFragments.get("site:stats");
    expect(stats?.cacheable).toBe(true);
    expect(stats?.maxAge).toBe(30);

    for (const d of cap.disposers) d();
    expect(cap.navItems).toHaveLength(0);
    expect(cap.slots).toHaveLength(0);
    expect(cap.pages.size).toBe(0);
    expect(cap.liveFragments.size).toBe(0);
  });

  test("entries:home matches pagination paths, clamps invalid page query, loads paged posts, and renders", async () => {
    const cap = captureEntriesSsr();
    const home = cap.pages.get("entries:home")!;
    expect(home.match("/")).toEqual({});
    expect(home.match("/page/2")).toEqual({ page: "2" });
    expect(home.match("/page/99999")).toEqual({ page: "99999" });
    expect(home.match("/page/0")).toBeNull();
    expect(home.match("/page/-1")).toBeNull();
    expect(home.match("/page/100000")).toBeNull();
    expect(home.match("/page/abc")).toBeNull();
    expect(home.match("/archive")).toBeNull();

    const env = createSqliteEnv(SAMPLE_SEED);
    try {
      const p1 = await home.load(
        {
          db: env.db,
          url: new URL("https://example.com/?page=0"),
          locale: "en",
          siteHint: { pageSize: 2, i18n: { defaultLocale: "en", enabledLocales: ["en"] } },
        } as never,
        {},
      );
      expect(p1).not.toBeNull();
      const d1 = p1!.data as { entries: unknown[]; total: number; page: number; pageSize: number };
      expect(d1.page).toBe(1);
      expect(d1.pageSize).toBe(2);
      expect(d1.entries.length).toBe(2);
      expect(d1.total).toBe(5);
      // Page 1 contains the newest 2 posts (no blurhash); page 2 contains alpha (with blurhash).
      expect(home.needsEnhancer?.(p1!.data as never, { blurhashEnabled: true })).toBe(false);

      const p2 = await home.load(
        {
          db: env.db,
          url: new URL("https://example.com/page/2"),
          locale: "en",
          siteHint: { pageSize: 2, i18n: { defaultLocale: "en", enabledLocales: ["en"] } },
        } as never,
        { page: "2" },
      );
      const d2 = p2!.data as { entries: unknown[]; page: number };
      expect(d2.page).toBe(2);
      expect(d2.entries.length).toBe(2);
      expect(home.needsEnhancer?.(p2!.data as never, { blurhashEnabled: true })).toBe(true);
      expect(home.needsEnhancer?.(p2!.data as never, { blurhashEnabled: false })).toBe(false);

      let calledModel: Record<string, unknown> | undefined;
      const out = home.render({
        data: p1!.data,
        site: mockSite(),
        slots: {},
        render: () => null,
        theme: {
          pages: {
            Home: ({ model }: { model: Record<string, unknown> }) => {
              calledModel = model;
              return "HOME_OK";
            },
          },
        },
      } as never);
      expect(out).toBe("HOME_OK" as never);
      expect(calledModel?.page).toBe(1);
    } finally {
      env.close();
    }
  });

  test("entries:archive matches /archive only and groups published posts descending by year", async () => {
    const cap = captureEntriesSsr();
    const archive = cap.pages.get("entries:archive")!;
    expect(archive.match("/archive")).toEqual({});
    expect(archive.match("/")).toBeNull();

    const env = createSqliteEnv(SAMPLE_SEED);
    try {
      const loaded = await archive.load(
        {
          db: env.db,
          url: new URL("https://example.com/archive"),
          locale: "en",
        } as never,
        {},
      );
      const groups = (loaded!.data as { groups: Array<{ year: string; entries: unknown[] }> })
        .groups;
      expect(groups.map((g) => g.year)).toEqual(["2026", "2025"]);
      expect(groups[0]?.entries.length).toBe(4);
      expect(groups[1]?.entries.length).toBe(1);
    } finally {
      env.close();
    }
  });

  test("entries:detail handles lookup guards, 301 canonical redirects, prose embeds, protected skipping, and slots", async () => {
    const cap = captureEntriesSsr();
    const detail = cap.pages.get("entries:detail")!;
    expect(detail.match("/post/alpha")).toEqual({
      type: "post",
      lookup: "alpha",
      decodedPath: "/post/alpha",
    });
    expect(detail.match("/about")).toEqual({
      type: "page",
      lookup: "about",
      decodedPath: "/about",
    });

    const env = createSqliteEnv(SAMPLE_SEED);
    try {
      expect(
        await detail.load(
          { db: env.db, url: new URL("https://example.com/post/"), locale: "en" } as never,
          { type: "post", lookup: "" },
        ),
      ).toBeNull();
      expect(
        await detail.load(
          { db: {}, url: new URL("https://example.com/post/alpha"), locale: "en" } as never,
          { type: "post", lookup: "alpha" },
        ),
      ).toBeNull();
      // Type mismatch (page requested as post) returns null.
      expect(
        await detail.load(
          { db: env.db, url: new URL("https://example.com/post/about"), locale: "en" } as never,
          { type: "post", lookup: "about", decodedPath: "/post/about" },
        ),
      ).toBeNull();

      // Non-canonical post permalink redirects 301 preserving query string & locale prefix.
      const redir = await detail.load(
        {
          db: env.db,
          url: new URL("https://example.com/zh-cn/2026/02/alpha?ref=rss"),
          locale: "zh-CN",
        } as never,
        { type: "post", lookup: "alpha", decodedPath: "/2026/02/alpha" },
      );
      expect(redir?.rawResponse?.status).toBe(301);
      expect(redir?.rawResponse?.cacheControl).toBe("public, max-age=300");
      expect(redir?.rawResponse?.headers?.Location).toBe("/zh-cn/post/alpha?ref=rss");

      // Public entry with data-rin-embed invokes loadProseEmbeds and renderProseEmbeds.
      let loadEmbedCalls = 0;
      const loadedEmbed = await detail.load(
        {
          db: env.db,
          url: new URL("https://example.com/post/embed-post"),
          locale: "en",
          loadProseEmbeds: async () => {
            loadEmbedCalls += 1;
            return { "poll:p1": { ok: true } };
          },
        } as never,
        { type: "post", lookup: "embed-post", decodedPath: "/post/embed-post" },
      );
      expect(loadEmbedCalls).toBe(1);
      const slotExtras = (loadedEmbed!.slotModel as { extras: Record<string, unknown> }).extras;
      expect(slotExtras[PROSE_EMBEDS_EXTRAS_KEY]).toEqual({ "poll:p1": { ok: true } });

      let renderEmbedCalls = 0;
      let capturedSlots: Record<string, unknown> | undefined;
      detail.render({
        data: loadedEmbed!.data,
        site: mockSite(),
        slots: {
          extra: {
            "entry:meta": "M",
            "entry:before-content": "B",
            "entry:after-prose": "AP",
            "entry:after-content": "AC",
          },
        },
        render: () => null,
        renderProseEmbeds: (html: string) => {
          renderEmbedCalls += 1;
          return `${html}<!--resolved-->`;
        },
        theme: {
          pages: {
            Entry: ({
              model,
              slots,
            }: {
              model: { entry: { renderedHtml: string } };
              slots: Record<string, unknown>;
            }) => {
              capturedSlots = slots;
              expect(model.entry.renderedHtml).toContain("<!--resolved-->");
              return "ENTRY_OK";
            },
          },
        },
      } as never);
      expect(renderEmbedCalls).toBe(1);
      expect(capturedSlots?.entryMeta).toBe("M");
      expect(capturedSlots?.beforeContent).toBe("B");
      expect(capturedSlots?.afterProse).toBe("AP");
      expect(capturedSlots?.afterContent).toBe("AC");

      // Protected entry MUST NOT invoke loadProseEmbeds or renderProseEmbeds.
      let lockedEmbedCalls = 0;
      const locked = await detail.load(
        {
          db: env.db,
          url: new URL("https://example.com/post/locked-embed"),
          locale: "en",
          loadProseEmbeds: async () => {
            lockedEmbedCalls += 1;
            return { leaked: true };
          },
        } as never,
        { type: "post", lookup: "locked-embed", decodedPath: "/post/locked-embed" },
      );
      expect(lockedEmbedCalls).toBe(0);
      detail.render({
        data: locked!.data,
        site: mockSite(),
        slots: {},
        render: () => null,
        renderProseEmbeds: () => {
          throw new Error("renderProseEmbeds must not run on protected entries");
        },
        theme: { pages: { Entry: () => "OK" } },
      } as never);
    } finally {
      env.close();
    }
  });

  test("entries:detail prepare emits enhancer node accurately for protected, plain, and feature-bearing entries", () => {
    const cap = captureEntriesSsr();
    const detail = cap.pages.get("entries:detail")!;
    const site = mockSite();

    const baseFeatures = {
      hasCode: false,
      hasMath: false,
      hasMermaid: false,
      hasImages: false,
      hasLive: false,
    };

    const protectedNodes: unknown[] = [];
    expect(
      detail.prepare?.(
        { entry: { isProtected: true, features: baseFeatures, renderedHtml: "" } } as never,
        site as never,
        protectedNodes as never,
      ),
    ).toBe(true);
    expect(protectedNodes).toHaveLength(1);

    const plainNodes: unknown[] = [];
    expect(
      detail.prepare?.(
        {
          entry: { isProtected: false, features: baseFeatures, renderedHtml: "<p>hello</p>" },
        } as never,
        site as never,
        plainNodes as never,
      ),
    ).toBe(false);
    expect(plainNodes).toHaveLength(0);

    const featureCases = [
      { html: "<pre><code>x</code></pre>", flag: "data-has-code" },
      { html: '<span data-rin-math="1"></span>', flag: "data-has-math" },
      { html: '<span class="katex">x</span>', flag: "data-has-math" },
      { html: '<div data-language="mermaid"></div>', flag: "data-has-mermaid" },
      { html: '<img src="/a.png" />', flag: "data-has-images" },
      { html: "<table><tr><td>1</td></tr></table>", flag: "data-has-tables" },
      { html: '<div data-rin-live="1"></div>', flag: "data-has-live" },
    ];
    for (const fc of featureCases) {
      const nodes: unknown[] = [];
      expect(
        detail.prepare?.(
          {
            entry: { isProtected: false, features: baseFeatures, renderedHtml: fc.html },
          } as never,
          site as never,
          nodes as never,
        ),
      ).toBe(true);
      expect(nodes).toHaveLength(1);
      const html = renderNode(nodes[0] as never);
      expect(html).toContain(fc.flag);
    }
  });

  test("site:stats handles missing db, view query, missing view fallback, missing table fallback, and propagates real errors", async () => {
    const cap = captureEntriesSsr();
    const stats = cap.liveFragments.get("site:stats")!;

    expect(await stats.render({ db: undefined } as never)).toBe(
      '<span class="rin-live-stats" data-count="0">0</span>',
    );

    const env = createSqliteEnv(SAMPLE_SEED);
    try {
      // Counts all 6 published listed entries (5 posts + 1 page; draft 7 excluded).
      const html = await stats.render({ db: env.db } as never);
      expect(html).toBe('<span class="rin-live-stats" data-count="6">6</span>');

      env.sqlite.exec("DROP VIEW IF EXISTS v_public_listed_entries;");
      const noViewHtml = await stats.render({ db: env.db } as never);
      expect(noViewHtml).toBe('<span class="rin-live-stats" data-count="6">6</span>');

      env.sqlite.exec("PRAGMA foreign_keys = OFF; DROP TABLE IF EXISTS entries;");
      const noTableHtml = await stats.render({ db: env.db } as never);
      expect(noTableHtml).toBe('<span class="rin-live-stats" data-count="0">0</span>');
    } finally {
      env.close();
    }

    const brokenDb = {
      prepare() {
        return {
          async first() {
            throw new Error("D1 timeout");
          },
        };
      },
    };
    await expect(stats.render({ db: brokenDb } as never)).rejects.toThrow("D1 timeout");
  });
});

describe("entriesSsrPlugin boundary invariants (black-box)", () => {
  test("home nav activePatterns matches /page/N and rejects /page/0 and out-of-range pages", () => {
    const cap = captureEntriesSsr();
    const homeNav = cap.navItems[0]!.factory(mockSite() as never) as {
      activePatterns?: RegExp[];
    };
    const patterns = homeNav.activePatterns ?? [];
    expect(patterns.length).toBeGreaterThan(0);
    const matches = (path: string) => patterns.some((re) => re.test(path));
    expect(matches("/page/1")).toBe(true);
    expect(matches("/page/42")).toBe(true);
    expect(matches("/page/99999")).toBe(true);
    expect(matches("/page/0")).toBe(false);
    expect(matches("/page/-1")).toBe(false);
    expect(matches("/page/100000")).toBe(false);
    expect(matches("/page/2/extra")).toBe(false);
  });

  test("entries:home load reads ?page=2 from searchParams when params.page absent and forwards entries contributors", async () => {
    const cap = captureEntriesSsr();
    const home = cap.pages.get("entries:home")!;
    const env = createSqliteEnv(SAMPLE_SEED);
    try {
      const requestedKeys: string[] = [];
      let contributorParsed = false;
      const contributor = {
        buildStatements: (session: { prepare: (sql: string) => unknown }) => [
          session.prepare("SELECT 1 AS ok"),
        ],
        parseResults: () => {
          contributorParsed = true;
          return 1;
        },
      };
      const loaded = await home.load(
        {
          db: env.db,
          url: new URL("https://example.com/?page=2"),
          locale: "en",
          siteHint: { pageSize: 2, i18n: { defaultLocale: "en", enabledLocales: ["en"] } },
          getBatchContributors: (key: string) => {
            requestedKeys.push(key);
            return key === "entries" ? [contributor] : [];
          },
        } as never,
        {},
      );
      expect(loaded).not.toBeNull();
      const data = loaded!.data as { page: number; entries: unknown[] };
      expect(data.page).toBe(2);
      expect(data.entries.length).toBe(2);
      expect(requestedKeys).toContain("entries");
      expect(contributorParsed).toBe(true);
    } finally {
      env.close();
    }
  });

  test("entries:archive groups by updatedAt when publishedAt missing, falls back to Unknown, and renders via theme.pages.Archive", async () => {
    const cap = captureEntriesSsr();
    const archive = cap.pages.get("entries:archive")!;
    const env = createSqliteEnv(`
      INSERT INTO entries (id, slug, type, status, author_id, listed, published_at, updated_at) VALUES
        (21, 'arch-updated', 'post', 'published', 1, 1, NULL, '2024-08-01T00:00:00.000Z'),
        (22, 'arch-unknown', 'post', 'published', 1, 1, NULL, '');
      INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, render_version, render_mode, plain_text, sort_order, updated_at) VALUES
        (21, 'en', 'Arch Updated', 's', 'md', '<p>u</p>', 99, 'worker', 'u', 0, '2024-08-01T00:00:00.000Z'),
        (22, 'en', 'Arch Unknown', 's', 'md', '<p>n</p>', 99, 'worker', 'n', 0, '2024-08-01T00:00:00.000Z');
    `);
    try {
      const loaded = await archive.load(
        { db: env.db, url: new URL("https://example.com/archive"), locale: "en" } as never,
        {},
      );
      const data = loaded!.data as {
        groups: Array<{ year: string; entries: Array<{ slug: string }> }>;
      };
      const byYear = new Map(data.groups.map((g) => [g.year, g.entries.map((e) => e.slug)]));
      expect(byYear.get("2024")).toEqual(["arch-updated"]);
      expect(byYear.get("Unknown")).toEqual(["arch-unknown"]);
      expect(byYear.has("null")).toBe(false);

      let receivedModel: { groups: unknown; site: unknown } | undefined;
      const out = archive.render({
        data: loaded!.data,
        site: mockSite(),
        slots: { marker: true },
        render: () => null,
        theme: {
          pages: {
            Archive: (args: { model: { groups: unknown; site: unknown } }) => {
              receivedModel = args.model;
              return "ARCHIVE_OK";
            },
          },
        },
      } as never);
      expect(out).toBe("ARCHIVE_OK" as never);
      expect(receivedModel?.groups).toEqual(data.groups);
    } finally {
      env.close();
    }
  });

  test("entries:detail returns null for missing entry, skips 301 for pages and canonical posts, and percent-encodes Unicode 301 slugs", async () => {
    const cap = captureEntriesSsr();
    const detail = cap.pages.get("entries:detail")!;
    const slug = "café-世界";
    const env = createSqliteEnv(`${SAMPLE_SEED}
      INSERT INTO entries (id, slug, type, status, author_id, listed, published_at, updated_at) VALUES
        (23, '${slug}', 'post', 'published', 1, 1, '2026-03-01T00:00:00.000Z', '2026-03-01T00:00:00.000Z');
      INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, render_version, render_mode, plain_text, sort_order, updated_at) VALUES
        (23, 'en', 'Cafe', 's', 'md', '<p>cafe</p>', 99, 'worker', 'cafe', 0, '2026-03-01T00:00:00.000Z');
    `);
    try {
      const missing = await detail.load(
        {
          db: env.db,
          url: new URL("https://example.com/post/no-such-entry"),
          locale: "en",
        } as never,
        { type: "post", lookup: "no-such-entry", decodedPath: "/post/no-such-entry" },
      );
      expect(missing).toBeNull();

      const pageResult = await detail.load(
        { db: env.db, url: new URL("https://example.com/about"), locale: "en" } as never,
        { type: "page", lookup: "about", decodedPath: "/about" },
      );
      expect(pageResult).not.toBeNull();
      expect(pageResult?.rawResponse).toBeUndefined();

      const canonical = await detail.load(
        { db: env.db, url: new URL("https://example.com/post/alpha"), locale: "en" } as never,
        { type: "post", lookup: "alpha", decodedPath: "/post/alpha" },
      );
      expect(canonical).not.toBeNull();
      expect(canonical?.rawResponse).toBeUndefined();
      expect(canonical?.slotModel).toBeDefined();

      const unicodeRedir = await detail.load(
        {
          db: env.db,
          url: new URL(`https://example.com/zh-cn/old/${encodeURIComponent(slug)}?ref=rss`),
          locale: "zh-CN",
        } as never,
        { type: "post", lookup: slug, decodedPath: `/old/${slug}` },
      );
      expect(unicodeRedir?.rawResponse?.status).toBe(301);
      expect(unicodeRedir?.rawResponse?.headers?.Location).toBe(
        `/zh-cn/post/${encodeURIComponent(slug)}?ref=rss`,
      );
    } finally {
      env.close();
    }
  });

  test("entries:detail tolerates null/undefined loadProseEmbeds and preserves existing extras keys", async () => {
    const cap = captureEntriesSsr();
    const detail = cap.pages.get("entries:detail")!;
    const env = createSqliteEnv(SAMPLE_SEED);
    const contributor = {
      buildStatements: (session: { prepare: (sql: string) => unknown }) => [
        session.prepare("SELECT 1 AS ok"),
      ],
      parseResults: (
        _results: unknown,
        _offset: number,
        state: { extras?: Record<string, unknown> },
      ) => {
        if (state.extras) state.extras["existing-key"] = { keep: true };
        return 1;
      },
    };
    const baseMatchCtx = {
      db: env.db,
      url: new URL("https://example.com/post/embed-post"),
      locale: "en",
      getBatchContributors: (key: string) => (key === "entry" ? [contributor] : []),
    };
    const params = { type: "post", lookup: "embed-post", decodedPath: "/post/embed-post" };
    try {
      for (const embedValue of [null, undefined]) {
        const loaded = await detail.load(
          {
            ...baseMatchCtx,
            loadProseEmbeds: async () => embedValue,
          } as never,
          params,
        );
        expect(loaded).not.toBeNull();
        expect(loaded!.rawResponse).toBeUndefined();
        const extras = (loaded!.slotModel as { extras: Record<string, unknown> }).extras;
        expect(extras["existing-key"]).toEqual({ keep: true });
        expect(extras[PROSE_EMBEDS_EXTRAS_KEY]).toBeUndefined();
      }

      const loadedWithEmbeds = await detail.load(
        {
          ...baseMatchCtx,
          loadProseEmbeds: async () => ({ "poll:p1": { ok: 1 } }),
        } as never,
        params,
      );
      const extras = (loadedWithEmbeds!.slotModel as { extras: Record<string, unknown> }).extras;
      expect(extras["existing-key"]).toEqual({ keep: true });
      expect(extras[PROSE_EMBEDS_EXTRAS_KEY]).toEqual({ "poll:p1": { ok: 1 } });
      expect((loadedWithEmbeds!.data as { extras: Record<string, unknown> }).extras).toEqual(
        extras,
      );
    } finally {
      env.close();
    }
  });

  test("entries:detail prepare detects each entry.features flag even with empty renderedHtml", () => {
    const cap = captureEntriesSsr();
    const detail = cap.pages.get("entries:detail")!;
    const site = mockSite();
    const baseFeatures = {
      hasCode: false,
      hasMath: false,
      hasMermaid: false,
      hasImages: false,
      hasLive: false,
    };
    const cases = [
      { flag: "hasCode", attr: "data-has-code" },
      { flag: "hasMath", attr: "data-has-math" },
      { flag: "hasMermaid", attr: "data-has-mermaid" },
      { flag: "hasImages", attr: "data-has-images" },
      { flag: "hasLive", attr: "data-has-live" },
    ] as const;

    for (const c of cases) {
      const nodes: unknown[] = [];
      const result = detail.prepare?.(
        {
          entry: {
            isProtected: false,
            features: { ...baseFeatures, [c.flag]: true },
            renderedHtml: "",
          },
        } as never,
        site as never,
        nodes as never,
      );
      expect(result).toBe(true);
      expect(nodes).toHaveLength(1);
      const html = renderNode(nodes[0] as never);
      expect(html).toContain(c.attr);
      expect(html).toContain("data-rin-prose-enhance");
      for (const other of cases) {
        if (other.flag !== c.flag) {
          expect(html).not.toContain(other.attr);
        }
      }
    }
  });

  test("entries:detail render without renderProseEmbeds leaves renderedHtml intact", async () => {
    const cap = captureEntriesSsr();
    const detail = cap.pages.get("entries:detail")!;
    const env = createSqliteEnv(SAMPLE_SEED);
    try {
      const loaded = await detail.load(
        {
          db: env.db,
          url: new URL("https://example.com/post/embed-post"),
          locale: "en",
          loadProseEmbeds: async () => ({ "poll:p1": { ok: true } }),
        } as never,
        { type: "post", lookup: "embed-post", decodedPath: "/post/embed-post" },
      );
      let renderedHtml: string | undefined;
      detail.render({
        data: loaded!.data,
        site: mockSite(),
        slots: {},
        render: () => null,
        theme: {
          pages: {
            Entry: ({ model }: { model: { entry: { renderedHtml: string } } }) => {
              renderedHtml = model.entry.renderedHtml;
              return "NO_RESOLVE";
            },
          },
        },
      } as never);
      expect(renderedHtml).toBe('<div data-rin-embed="poll:p1"></div>');
    } finally {
      env.close();
    }
  });

  test("site:stats propagates non-missing-table errors on the fallback entries query", async () => {
    const cap = captureEntriesSsr();
    const stats = cap.liveFragments.get("site:stats")!;
    const fallbackFailureDb = {
      prepare(sql: string) {
        return {
          async first() {
            if (sql.includes("v_public_listed_entries")) {
              throw new Error("no such table: v_public_listed_entries");
            }
            throw new Error("D1 fallback disk I/O error");
          },
        };
      },
    };
    await expect(stats.render({ db: fallbackFailureDb } as never)).rejects.toThrow(
      "D1 fallback disk I/O error",
    );
  });
});
