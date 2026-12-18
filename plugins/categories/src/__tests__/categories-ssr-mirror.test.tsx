/** @jsxImportSource @openrin/jsx */
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { SETTING_KEYS } from "@openrin/core";
import { loadTranslator } from "@openrin/i18n/async";
import { renderHtmlDocument } from "@openrin/jsx";
import type {
  SsrNavItemProvider,
  SsrPageDefinition,
  SsrRegistryService,
} from "@openrin/plugin-kernel/ssr";
import type { RinEnv } from "@openrin/server";
import { themeClassic } from "@openrin/theme-classic";
import type { RinTheme, ThemeSiteViewModel } from "@openrin/theme-sdk";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import { buildCorePaths, classifyMirrorMutation } from "../../../r2-mirror/src/mirror/paths.ts";
import { prepareMirrorPlan } from "../../../r2-mirror/src/mirror/plan.ts";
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

function collectCategoriesSsrRegistrations() {
  const pages: SsrPageDefinition<unknown>[] = [];
  const navBuilders: SsrNavItemProvider[] = [];
  const batchTargets: string[] = [];

  const mockSsr: SsrRegistryService = {
    addNavItem(builder) {
      navBuilders.push(builder);
      return () => {};
    },
    addPage(def) {
      pages.push(def as SsrPageDefinition<unknown>);
      return () => {};
    },
    addSlot() {
      return () => {};
    },
    addLiveFragment() {
      return () => {};
    },
    extendPageBatch(target) {
      batchTargets.push(target);
      return () => {};
    },
    registerEnhancerTrigger() {
      return () => {};
    },
  };

  categoriesSsrPlugin.apply(
    {
      require: (name: string) => {
        if (name === "ssr") return mockSsr;
        throw new Error(`Unexpected require: ${name}`);
      },
      service: () => undefined,
      onDispose: () => {},
    } as never,
    {},
  );

  return { pages, navBuilders, batchTargets };
}

describe("@openrin/plugin-categories SSR & R2 mirror", () => {
  test("SSR registers nav, batch contributors, /categories index, /categories/:slug detail, and fallback theme", async () => {
    const { d1 } = createCategoryTestDb();
    const t = await loadTranslator("en");
    const { pages, navBuilders, batchTargets } = collectCategoriesSsrRegistrations();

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

    expect(batchTargets).toEqual(["entries", "entry"]);
    const navItems = navBuilders
      .map((b) => b(siteViewModel as unknown as Record<string, unknown>))
      .filter((item): item is NonNullable<typeof item> => Boolean(item));
    expect(navItems.some((item) => item.path === "/categories")).toBe(true);

    const indexUrl = new URL("https://rin.example/categories");
    const indexPage = pages.find((p) => p.id === "categories-index");
    expect(indexPage).toBeDefined();
    const indexParams = indexPage!.match("/categories");
    expect(indexParams).toEqual({});
    const indexLoaded = await indexPage!.load(
      {
        db: d1 as never,
        url: indexUrl,
        path: "/categories",
        site: {},
        preloadedSite: undefined as unknown as Record<string, unknown>,
        locale: "en",
      },
      indexParams!,
    );
    expect(indexLoaded).not.toBeNull();
    const indexHtml = await renderHtmlDocument(
      indexPage!.render({
        data: indexLoaded!.data,
        url: indexUrl,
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

    // Detail page for parent category `tech` renders breadcrumb, child pill `Vue 3`, and descendant post `Vue Guide`
    const detailUrl = new URL("https://rin.example/categories/tech");
    const detailPage = pages.find((p) => p.id === "category-detail");
    expect(detailPage).toBeDefined();
    const detailParams = detailPage!.match("/categories/tech");
    expect(detailParams).toEqual({ slug: "tech" });
    expect(detailPage!.match("/categories/tech/page/2")).toEqual({ slug: "tech", page: "2" });

    const detailLoaded = await detailPage!.load(
      {
        db: d1 as never,
        url: detailUrl,
        path: "/categories/tech",
        site: {},
        preloadedSite: undefined as unknown as Record<string, unknown>,
        locale: "en",
      },
      detailParams!,
    );
    expect(detailLoaded).not.toBeNull();
    const detailHtml = await renderHtmlDocument(
      detailPage!.render({
        data: detailLoaded!.data,
        url: detailUrl,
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

    // Fallback theme without custom Categories / CategoryDetail pages still renders via theme.Layout
    const minimalTheme: RinTheme = {
      ...themeClassic,
      pages: { NotFound: themeClassic.pages.NotFound },
    };
    const fallbackHtml = await renderHtmlDocument(
      detailPage!.render({
        data: detailLoaded!.data,
        url: detailUrl,
        theme: minimalTheme as unknown as Record<string, unknown>,
        site: siteViewModel as unknown as Record<string, unknown>,
        render: { origin: "https://rin.example", pathname: "/categories/tech" },
        slots: {},
        renderIsland: () => null,
      }) as never,
    );
    expect(fallbackHtml).toContain("Engineering");
    expect(fallbackHtml).toContain("Vue Guide");

    // Entry page displays subtle category badge when entry.category is present
    const entryHtml = await renderHtmlDocument(
      themeClassic.pages.Entry!({
        model: {
          site: siteViewModel,
          entry: {
            id: 1,
            slug: "vue-guide",
            type: "post",
            status: "published",
            pinned: false,
            listed: true,
            coverImage: null,
            publishedAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
            author: { id: 1, username: "admin", displayName: "Admin", avatarUrl: null },
            tags: [],
            category: { id: 2, slug: "vue", name: "Vue 3" },
            locale: "en",
            requestedLocale: "en",
            isFallbackLocale: false,
            availableLocales: ["en"],
            title: "Vue Guide",
            summary: "Deep dive",
            aiSummary: null,
            readingTimeMinutes: 2,
            contentMd: "Hello Vue",
            renderedHtml: "<p>Hello Vue</p>",
            toc: [],
            features: { hasCode: false, hasMath: false, hasMermaid: false, hasImages: false },
            renderVersion: 1,
            renderMode: "browser-full",
          },
        },
        slots: {},
        render: { origin: "https://rin.example", pathname: "/post/vue-guide" },
      }),
    );
    expect(entryHtml).toContain("classic-category-badge");
    expect(entryHtml).toContain('href="/categories/vue"');
    expect(entryHtml).toContain("Vue 3");
  });

  test("R2 mirror paths and full/incremental plans include categories only when enabled", async () => {
    expect(classifyMirrorMutation("/api/v1/admin/categories", "POST", null)).toEqual({
      scope: "full",
    });
    expect(classifyMirrorMutation("/api/v1/admin/categories/5", "DELETE", null)).toEqual({
      scope: "full",
    });

    const disabledPaths = buildCorePaths(["en", "zh-CN"], "en", 1, 10, { categories: false });
    expect(disabledPaths).not.toContain("/categories");
    expect(disabledPaths).not.toContain("/zh-cn/categories");

    const enabledPaths = buildCorePaths(["en", "zh-CN"], "en", 1, 10, { categories: true });
    expect(enabledPaths).toContain("/categories");
    expect(enabledPaths).toContain("/zh-cn/categories");

    const { d1 } = createCategoryTestDb();
    const stored = new Map<string, string>();
    const bucket = {
      get: async (key: string) => {
        const val = stored.get(key);
        return val !== undefined ? { text: async () => val } : null;
      },
      put: async (key: string, val: string) => {
        stored.set(key, String(val));
      },
      delete: async () => {},
      head: async () => null,
      list: async () => ({ objects: [], truncated: false, delimitedPrefixes: [] }),
    } as unknown as R2Bucket;

    const env = { DB: d1, SITE_BUCKET: bucket } as unknown as RinEnv;
    const fullPlan = await prepareMirrorPlan(env, { scope: "full" });
    expect(fullPlan).not.toBeNull();
    expect(fullPlan!.pathsToWrite).toContain("/categories");
    expect(fullPlan!.pathsToWrite).toContain("/zh-cn/categories");
    expect(fullPlan!.pathsToWrite).toContain("/categories/tech");
    expect(fullPlan!.pathsToWrite).toContain("/zh-cn/categories/tech");
    expect(fullPlan!.pathsToWrite).toContain("/categories/vue");
    expect(fullPlan!.pathsToWrite).toContain("/zh-cn/categories/vue");

    // Incremental entry mirror plan refreshes /categories and /categories/:slug
    stored.set(
      "_rin_mirror_manifest.json",
      JSON.stringify({
        epoch: 1,
        updatedAt: "2026-01-01T00:00:00.000Z",
        keys: ["index.html", "categories/index.html", "post/vue-guide/index.html"],
        entryKeys: { "1": ["post/vue-guide/index.html"] },
      }),
    );
    const entryPlan = await prepareMirrorPlan(env, { scope: "entry", entryId: 1 });
    expect(entryPlan).not.toBeNull();
    expect(entryPlan!.pathsToWrite).toContain("/categories");
    expect(entryPlan!.pathsToWrite).toContain("/categories/tech");
    expect(entryPlan!.pathsToWrite).toContain("/categories/vue");
  });
});
