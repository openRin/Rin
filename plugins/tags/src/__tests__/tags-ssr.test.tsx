import { describe, expect, test } from "bun:test";
import { Router } from "@openrin/contracts/router";
import { DEFAULT_PUBLIC_SITE_CONFIG } from "@openrin/core";
import { createTranslator } from "@openrin/i18n";
import { renderHtmlDocument } from "@openrin/jsx";
import type { SsrPageDefinition } from "@openrin/plugin-kernel/ssr";
import type { ServerEnv } from "@openrin/server";
import { handleAppError } from "@openrin/server/errors";
import { createTagsRoutes } from "../server/routes.ts";
import tagsSsrPlugin from "../ssr.tsx";

function capturePages(): {
  pages: Map<string, SsrPageDefinition>;
  navItem: { label: string; path: string; activePatterns?: RegExp[] };
} {
  const pages = new Map<string, SsrPageDefinition>();
  let capturedNav: { label: string; path: string; activePatterns?: RegExp[] } | null = null;
  const mockSsr = {
    addNavItem(fn: (site: unknown) => { label: string; path: string; activePatterns?: RegExp[] }) {
      capturedNav = fn({ t: (k: string) => k });
      return () => {};
    },
    extendPageBatch() {
      return () => {};
    },
    addPage(def: SsrPageDefinition) {
      pages.set(def.id, def);
      return () => {};
    },
  };
  tagsSsrPlugin.apply(
    {
      require: () => mockSsr,
      service: () => undefined,
      onDispose: () => {},
    } as never,
    {} as never,
  );
  return { pages, navItem: capturedNav! };
}

function captureTagDetailPage(): {
  page: SsrPageDefinition;
  navItem: { label: string; path: string; activePatterns?: RegExp[] };
} {
  const { pages, navItem } = capturePages();
  return { page: pages.get("tag-detail")!, navItem };
}

function createFakeDb(tag: { id: number; slug: string; name: string }, total: number) {
  const seenSql: Array<{ sql: string; args: unknown[] }> = [];
  const db = {
    prepare(sql: string) {
      return {
        _sql: sql,
        _args: [] as unknown[],
        bind(...args: unknown[]) {
          this._args = args;
          seenSql.push({ sql, args });
          return this;
        },
        async all() {
          return { results: [] };
        },
        async first() {
          return null;
        },
      };
    },
    async batch(stmts: Array<{ _sql: string; _args: unknown[] }>) {
      return stmts.map((stmt) => {
        if (stmt._sql.includes("FROM entries e")) {
          if (stmt._sql.includes("WITH page_entries")) {
            return {
              results: [
                {
                  id: 11,
                  slug: "post-11",
                  type: "post",
                  status: "published",
                  pinned: 0,
                  listed: 1,
                  cover_image: null,
                  published_at: "2026-12-19T08:00:00.000Z",
                  updated_at: "2026-12-19T08:00:00.000Z",
                  author_id: 1,
                  username: "alice",
                  display_name: "Alice",
                  avatar_url: null,
                  _total: total,
                  _translations_json: JSON.stringify([
                    {
                      entry_id: 11,
                      locale: "en",
                      title: "Post 11",
                      summary: "Summary 11",
                      ai_summary: null,
                      plain_len: 120,
                      plain_bytes: 120,
                      sort_order: 0,
                      id: 1,
                    },
                  ]),
                },
              ],
            };
          }
          if (stmt._sql.includes("COUNT(")) {
            return { results: [{ total }] };
          }
          return {
            results: [
              {
                id: 11,
                slug: "post-11",
                type: "post",
                status: "published",
                pinned: 0,
                listed: 1,
                cover_image: null,
                published_at: "2026-12-19T08:00:00.000Z",
                updated_at: "2026-12-19T08:00:00.000Z",
                author_id: 1,
                author_username: "alice",
                author_display_name: "Alice",
                author_avatar: null,
              },
            ],
          };
        }
        if (stmt._sql.includes("FROM tags")) {
          return { results: [tag] };
        }
        if (stmt._sql.includes("FROM entry_translations")) {
          return {
            results: [
              {
                entry_id: 11,
                locale: "en",
                title: "Post 11",
                summary: "Summary 11",
                ai_summary: null,
                reading_time_minutes: 2,
              },
            ],
          };
        }
        return { results: [] };
      });
    },
  };
  return { db, seenSql };
}

describe("tags SSR pagination", () => {
  test("matches /tags/:slug and /tags/:slug/page/:page and registers activePatterns", () => {
    const { page, navItem } = captureTagDetailPage();
    expect(navItem.activePatterns?.some((re) => re.test("/tags/tech/page/2"))).toBe(true);
    expect(page.match("/tags/tech")).toEqual({ slug: "tech" });
    expect(page.match("/tags/tech/page/2")).toEqual({ slug: "tech", page: "2" });
    expect(page.match("/tags/tech/page/0")).toBeNull();
    expect(page.match("/tags/tech/page/abc")).toBeNull();
  });

  test("loads paginated tag entries, rejects invalid ?page=, and renders fallback pagination", async () => {
    const { page } = captureTagDetailPage();
    const { db, seenSql } = createFakeDb({ id: 1, slug: "tech", name: "Tech" }, 25);
    const preloadedSite = {
      siteName: "Rin",
      siteDescription: "",
      siteAvatar: "",
      siteFavicon: "",
      i18n: { defaultLocale: "en", enabledLocales: ["en"], showUntranslatedInList: false },
      modules: {},
      themeSettings: {},
      initialized: true,
      embeddedAdminEnabled: false,
      footerHtml: "",
      siteHead: "",
      pageSize: 10,
      cacheEpoch: 1,
    };

    const invalid = await page.load(
      {
        db,
        url: new URL("https://rin.example/tags/tech?page=0"),
        preloadedSite,
        locale: "en",
      } as never,
      { slug: "tech" },
    );
    expect(invalid).toBeNull();

    const loaded = await page.load(
      {
        db,
        url: new URL("https://rin.example/tags/tech/page/2"),
        preloadedSite,
        locale: "en",
      } as never,
      { slug: "tech", page: "2" },
    );
    expect(loaded).not.toBeNull();
    const entryQuery = seenSql.find((q) => q.sql.includes("FROM entries e"));
    expect(entryQuery?.args).toContain(10);

    const t = createTranslator("en");
    const html = await renderHtmlDocument(
      page.render({
        data: loaded!.data,
        site: {
          ...preloadedSite,
          locale: "en",
          defaultLocale: "en",
          enabledLocales: ["en"],
          navItems: [],
          localeLinks: [],
          t,
        },
        theme: {
          Layout: ({ children }: { children?: unknown }) => children,
          pages: {},
        },
        slots: {},
        render: { origin: "https://rin.example", pathname: "/tags/tech/page/2" },
      } as never) as never,
    );

    expect(html).toContain('href="/tags/tech"');
    expect(html).toContain('href="/tags/tech/page/3"');
    expect(html).toContain("Page 2 of 3");
  });

  test("tags-index load and GET /v1/tags return empty tags cleanly when tags table is missing", async () => {
    const { pages } = capturePages();
    const tagsIndex = pages.get("tags-index")!;
    const missingErr = new Error("D1_ERROR: no such table: tags");
    const preloadedSite = { siteTitle: "Preloaded Blog" };

    const missingTagsOnlyDb = {
      prepare(sql: string) {
        return {
          bind() {
            return this;
          },
          async all() {
            if (sql.includes("FROM tags")) throw missingErr;
            return {
              results: [
                {
                  key: "site.name",
                  value_json: JSON.stringify("Recovered Blog"),
                },
              ],
            };
          },
        };
      },
      async batch() {
        throw missingErr;
      },
    };

    const withPreloaded = await tagsIndex.load(
      {
        db: missingTagsOnlyDb,
        url: new URL("https://rin.example/tags"),
        preloadedSite,
        locale: "en",
      } as never,
      {},
    );
    expect(withPreloaded).toEqual({ data: { tags: [] }, site: preloadedSite });

    const withoutPreloaded = await tagsIndex.load(
      {
        db: missingTagsOnlyDb,
        url: new URL("https://rin.example/tags"),
        locale: "en",
      } as never,
      {},
    );
    expect(withoutPreloaded?.data).toEqual({ tags: [] });
    expect((withoutPreloaded?.site as { siteName?: string })?.siteName).toBe("Recovered Blog");

    const allMissingDb = {
      prepare() {
        return {
          bind() {
            return this;
          },
          async all() {
            throw missingErr;
          },
        };
      },
      async batch() {
        throw missingErr;
      },
    };
    const fallbackSite = await tagsIndex.load(
      {
        db: allMissingDb,
        url: new URL("https://rin.example/tags"),
        locale: "en",
      } as never,
      {},
    );
    expect(fallbackSite).toEqual({
      data: { tags: [] },
      site: DEFAULT_PUBLIC_SITE_CONFIG as unknown as Record<string, unknown>,
    });

    const app = new Router<ServerEnv>();
    app.onError(handleAppError);
    app.use("*", async (c, next) => {
      c.set("rawDb" as never, allMissingDb as never);
      await next();
    });
    app.route("/v1/tags", createTagsRoutes());
    const execCtx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
    for (const url of ["https://rin.example/v1/tags", "https://rin.example/v1/tags?locale=en"]) {
      const res = await app.fetch(new Request(url), {} as never, execCtx);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ items: [] });
    }
  });
});
