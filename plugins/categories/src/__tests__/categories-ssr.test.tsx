/** @jsxImportSource @openrin/jsx */
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { CategoryDTO } from "@openrin/blog-core/contracts";
import { type FastBatchContributor, fetchSiteContextFast } from "@openrin/blog-core/fast-reader";
import { SETTING_KEYS } from "@openrin/core";
import { loadTranslator } from "@openrin/i18n/async";
import { renderHtmlDocument } from "@openrin/jsx";
import type {
  SsrNavItemProvider,
  SsrPageBatchContribution,
  SsrPageBatchContributor,
  SsrPageBatchKind,
  SsrPageDefinition,
  SsrPluginDefinition,
  SsrRegistryService,
} from "@openrin/plugin-kernel/ssr";
import { themeClassic } from "@openrin/theme-classic";
import type { RinTheme, ThemeSiteViewModel } from "@openrin/theme-sdk";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import entriesSsrPlugin from "../../../entries/src/ssr.tsx";
import { registerCategoriesI18n } from "../i18n/index.ts";
import { CATEGORIES_MIGRATIONS } from "../migrations.ts";
import categoriesSsrPlugin from "../ssr.tsx";

registerCategoriesI18n();

function createCategoryTestDb() {
  const sqlite = new Database(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  for (const file of [
    "0000_init.sql",
    "0001_moment_translations.sql",
    "0002_entry_translation_order.sql",
    "0011_entry_password.sql",
    "0012_entry_pinned_at.sql",
    "0013_entries_discovery_perf_indexes.sql",
    "0017_entry_raw_html.sql",
  ]) {
    sqlite.exec(readFileSync(resolve(import.meta.dir, `../../../../migrations/${file}`), "utf8"));
  }
  for (const mig of CATEGORIES_MIGRATIONS) {
    sqlite.exec(mig.sql);
  }
  sqlite.exec(`
    INSERT INTO users (id, username, email, display_name, password_hash, role)
    VALUES (1, 'admin', 'a@b.c', 'Admin', 'h', 'admin');
    INSERT INTO categories (id, slug, name, description, parent_id, sort_order)
    VALUES
      (1, 'tech', 'Engineering', 'Tech notes', NULL, 1),
      (2, 'vue', 'Vue 3', 'Frontend framework', 1, 1);
    INSERT INTO entries (id, slug, type, status, author_id, pinned, listed, published_at, category_id)
    VALUES
      (1, 'vue-guide', 'post', 'published', 1, 0, 1, '2026-01-01T00:00:00.000Z', 2);
    INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, plain_text, sort_order)
    VALUES
      (1, 'en', 'Vue Guide', 'Deep dive into Vue', 'Hello Vue', '<p>Hello Vue</p>', 'Hello Vue', 0);
    INSERT OR REPLACE INTO site_settings (key, value_json, is_public) VALUES
      ('${SETTING_KEYS.I18N_CONFIG}', '{"defaultLocale":"en","enabledLocales":["en","zh-CN"],"showUntranslatedInList":true}', 1),
      ('${SETTING_KEYS.MODULES_STATES}', '{"tags":true,"categories":true,"moments":false,"friends":false,"search":false}', 1);
  `);
  return { sqlite, d1: createSqliteD1Mock(sqlite) };
}

function createTestSsrHost(plugins: readonly SsrPluginDefinition[]) {
  const pages: SsrPageDefinition<unknown>[] = [];
  const navBuilders: SsrNavItemProvider[] = [];
  const batchMap: Record<SsrPageBatchKind, SsrPageBatchContributor[]> = {
    entries: [],
    entry: [],
  };
  const registry: SsrRegistryService = {
    addNavItem(builder) {
      navBuilders.push(builder);
      return () => {};
    },
    addPage(def) {
      pages.push(def as SsrPageDefinition<unknown>);
      return () => {};
    },
    addSlot: () => () => {},
    addLiveFragment: () => () => {},
    extendPageBatch(kind, contributor) {
      batchMap[kind].push(contributor);
      return () => {};
    },
    registerEnhancerTrigger: () => () => {},
    addProseEmbed: () => () => {},
  };
  for (const plugin of plugins) {
    plugin.apply(
      {
        require: (name: string) => {
          if (name === "ssr") return registry;
          throw new Error(`Unexpected require: ${name}`);
        },
        service: () => undefined,
        onDispose: () => {},
      } as never,
      {},
    );
  }
  const getBatchContributors = (kind: SsrPageBatchKind): FastBatchContributor[] =>
    batchMap[kind].map((contributor) => {
      let active: SsrPageBatchContribution | null | undefined = null;
      return {
        buildFilter(session, ctx) {
          const plan = contributor({
            db: session as never,
            params: ctx as unknown as Record<string, unknown>,
          })?.filter;
          if (!plan) return null;
          return {
            whereSql: plan.whereSql,
            whereArgs: plan.whereArgs as (string | number)[],
          };
        },
        buildStatements(session, ctx) {
          active = contributor({
            db: session as never,
            params: ctx as unknown as Record<string, unknown>,
          });
          return (active?.statements ?? []) as unknown as D1PreparedStatement[];
        },
        parseResults(results, offset, state) {
          const len = active?.statements?.length ?? 0;
          active?.parse?.(
            results.slice(offset, offset + len) as never,
            state as unknown as Record<string, unknown>,
          );
          return len;
        },
      };
    });
  return {
    navBuilders,
    async matchAndLoad(path: string, db: D1Database, site: Record<string, unknown>, locale = "en") {
      const ordered = [...pages].sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
      const url = new URL(`https://rin.example${path}`);
      for (const def of ordered) {
        const params = def.match(path);
        if (!params) continue;
        const loaded = await def.load(
          {
            path,
            url,
            db: db as never,
            site,
            preloadedSite: site,
            locale,
            getBatchContributors,
          },
          params,
        );
        if (loaded) return { def, loaded, url };
      }
      return null;
    },
  };
}

function spyD1(raw: D1Database) {
  const preparedSql: string[] = [];
  let rttCalls = 0;
  let inBatch = false;
  const wrapStmt = (stmt: D1PreparedStatement): D1PreparedStatement =>
    new Proxy(stmt, {
      get(target, prop, receiver) {
        if (prop === "bind") {
          return (...args: unknown[]) => wrapStmt(target.bind(...args));
        }
        if (prop === "all" || prop === "first" || prop === "run" || prop === "raw") {
          return (...args: unknown[]) => {
            if (!inBatch) rttCalls += 1;
            return (target[prop] as (...a: unknown[]) => unknown)(...args);
          };
        }
        const val = Reflect.get(target, prop, receiver);
        return typeof val === "function" ? val.bind(target) : val;
      },
    });
  const wrapClient = <T extends object>(client: T): T =>
    new Proxy(client, {
      get(target, prop, receiver) {
        if (prop === "prepare") {
          return (query: string) => {
            preparedSql.push(query);
            return wrapStmt((target as unknown as D1Database).prepare(query));
          };
        }
        if (prop === "batch") {
          return async (stmts: D1PreparedStatement[]) => {
            rttCalls += 1;
            inBatch = true;
            try {
              return await (target as unknown as D1Database).batch(stmts);
            } finally {
              inBatch = false;
            }
          };
        }
        if (prop === "withSession") {
          return (...args: unknown[]) =>
            wrapClient(
              (target as unknown as { withSession: (...a: unknown[]) => object }).withSession(
                ...args,
              ),
            );
        }
        const val = Reflect.get(target, prop, receiver);
        return typeof val === "function" ? val.bind(target) : val;
      },
    });
  const db = wrapClient(raw);
  return {
    db,
    reset() {
      preparedSql.length = 0;
      rttCalls = 0;
    },
    getSql: () => [...preparedSql],
    getRtts: () => rttCalls,
  };
}

describe("@openrin/plugin-categories SSR & D1 query efficiency", () => {
  test("SSR renders /categories, /categories/:slug, fallback theme, and escapes XSS safely", async () => {
    const { d1 } = createCategoryTestDb();
    const t = await loadTranslator("en");
    const host = createTestSsrHost([entriesSsrPlugin, categoriesSsrPlugin]);
    const siteCfg = await fetchSiteContextFast(d1);

    const siteViewModel: ThemeSiteViewModel = {
      siteName: "Rin",
      siteDescription: "Blog",
      siteAvatar: "",
      siteFavicon: "",
      footerHtml: "",
      initialized: true,
      embeddedAdminEnabled: true,
      locale: "en",
      defaultLocale: "en",
      enabledLocales: ["en"],
      localeLinks: [],
      navItems: [],
      modules: { categories: true, tags: true },
      themeSettings: {},
      t,
    };

    const navItems = host.navBuilders
      .map((b) => b(siteViewModel as unknown as Record<string, unknown>))
      .filter((item): item is NonNullable<typeof item> => Boolean(item));
    expect(navItems.some((item) => item.path === "/categories")).toBe(true);

    const indexMatch = await host.matchAndLoad(
      "/categories",
      d1,
      siteCfg as unknown as Record<string, unknown>,
    );
    expect(indexMatch).not.toBeNull();
    const indexHtml = await renderHtmlDocument(
      indexMatch!.def.render({
        data: indexMatch!.loaded.data,
        url: indexMatch!.url,
        theme: themeClassic as unknown as Record<string, unknown>,
        site: siteViewModel as unknown as Record<string, unknown>,
        render: { origin: "https://rin.example", pathname: "/categories" },
        slots: {},
        renderIsland: () => null,
      }) as never,
    );
    expect(indexHtml).toContain("Engineering");
    expect(indexHtml).toContain("Vue 3");
    expect(indexHtml).toContain('href="/categories/tech"');
    expect(indexHtml).toContain('href="/categories/vue"');

    const detailMatch = await host.matchAndLoad(
      "/categories/tech",
      d1,
      siteCfg as unknown as Record<string, unknown>,
    );
    expect(detailMatch).not.toBeNull();
    const detailHtml = await renderHtmlDocument(
      detailMatch!.def.render({
        data: detailMatch!.loaded.data,
        url: detailMatch!.url,
        theme: themeClassic as unknown as Record<string, unknown>,
        site: siteViewModel as unknown as Record<string, unknown>,
        render: { origin: "https://rin.example", pathname: "/categories/tech" },
        slots: {},
        renderIsland: () => null,
      }) as never,
    );
    expect(detailHtml).toContain("classic-category-breadcrumb");
    expect(detailHtml).toContain("Vue 3");
    expect(detailHtml).toContain("Vue Guide");
    expect(detailHtml).toContain("classic-category-badge");

    // Fallback theme without custom Categories / CategoryDetail pages
    const minimalTheme: RinTheme = {
      ...themeClassic,
      pages: { NotFound: themeClassic.pages.NotFound },
    };
    const fallbackHtml = await renderHtmlDocument(
      detailMatch!.def.render({
        data: detailMatch!.loaded.data,
        url: detailMatch!.url,
        theme: minimalTheme as unknown as Record<string, unknown>,
        site: siteViewModel as unknown as Record<string, unknown>,
        render: { origin: "https://rin.example", pathname: "/categories/tech" },
        slots: {},
        renderIsland: () => null,
      }) as never,
    );
    expect(fallbackHtml).toContain("Engineering");
    expect(fallbackHtml).toContain("Vue Guide");

    // XSS escaping + cyclic CategoryDTO safety in themeClassic.pages.Categories
    const xssCat: CategoryDTO = {
      id: 99,
      slug: "xss-test",
      name: '<script>alert("x")</script>',
      description: '<img src=x onerror="alert(1)">',
      parentId: null,
      sortOrder: 0,
      postCount: 1,
      children: [],
    };
    xssCat.children = [xssCat];
    const xssHtml = await renderHtmlDocument(
      themeClassic.pages.Categories!({
        model: { site: siteViewModel, categories: [xssCat] },
        slots: {},
        render: { origin: "https://rin.example", pathname: "/categories" },
      }),
    );
    expect(xssHtml).not.toContain("<script>alert");
    expect(xssHtml).toContain("&lt;script&gt;alert");
    expect(xssHtml).not.toContain('<img src=x onerror="alert(1)">');
  });

  test("D1 query budget: 0 category queries when disabled, +1 batched stmt / 0 extra RTTs when enabled, no duplicate /categories/:slug queries", async () => {
    const { d1 } = createCategoryTestDb();
    const spy = spyD1(d1);
    const siteCfg = (await fetchSiteContextFast(d1)) as unknown as Record<string, unknown>;

    // 1. Disabled: Home and Entry SSR run 0 queries referencing categories
    const disabledHost = createTestSsrHost([entriesSsrPlugin]);
    spy.reset();
    await disabledHost.matchAndLoad("/", spy.db, siteCfg);
    const disabledHomeRtts = spy.getRtts();
    expect(disabledHomeRtts).toBe(1);
    expect(spy.getSql().filter((s) => /\bcategories\b/i.test(s))).toHaveLength(0);

    spy.reset();
    await disabledHost.matchAndLoad("/post/vue-guide", spy.db, siteCfg);
    const disabledEntryRtts = spy.getRtts();
    expect(disabledEntryRtts).toBe(1);
    expect(spy.getSql().filter((s) => /\bcategories\b/i.test(s))).toHaveLength(0);

    // 2. Enabled: Home & Entry SSR add 0 extra RTTs and exactly 1 batched category query
    const enabledHost = createTestSsrHost([entriesSsrPlugin, categoriesSsrPlugin]);
    spy.reset();
    await enabledHost.matchAndLoad("/", spy.db, siteCfg);
    expect(spy.getRtts()).toBe(disabledHomeRtts);
    expect(spy.getSql().filter((s) => /\bcategories\b/i.test(s))).toHaveLength(1);

    spy.reset();
    await enabledHost.matchAndLoad("/post/vue-guide", spy.db, siteCfg);
    expect(spy.getRtts()).toBe(disabledEntryRtts);
    expect(spy.getSql().filter((s) => /\bcategories\b/i.test(s))).toHaveLength(1);

    // 3. /categories with preloadedSite: 1 RTT, 2 statements (no redundant site_settings or dual count scan)
    spy.reset();
    await enabledHost.matchAndLoad("/categories", spy.db, siteCfg);
    expect(spy.getRtts()).toBe(1);
    expect(spy.getSql()).toHaveLength(2);

    // 4. /categories/tech via SSR host: no duplicate contributor filter or hydration statement
    spy.reset();
    await enabledHost.matchAndLoad("/categories/tech", spy.db, siteCfg);
    expect(spy.getRtts()).toBe(2); // 1 RTT tree/counts + 1 RTT entries list & hydrate
    const detailSql = spy.getSql();
    expect(detailSql.filter((s) => s.includes("INNER JOIN categories c"))).toHaveLength(1);
    const entryListSql = detailSql.find((s) => s.includes("ORDER BY e.pinned DESC"))!;
    expect(entryListSql.match(/e\.category_id IN/g)).toHaveLength(1);
  });
});
