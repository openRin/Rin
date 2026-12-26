import { describe, expect, test } from "bun:test";
import { Router } from "@openrin/contracts/router";
import { createTranslator } from "@openrin/i18n";
import { renderHtmlDocument } from "@openrin/jsx";
import type { SsrPageDefinition } from "@openrin/plugin-kernel/ssr";
import type { ServerEnv } from "@openrin/server";
import { handleAppError } from "@openrin/server/errors";
import { createMomentsRoutes } from "../server/moments.ts";
import { MOMENTS_PAGE_SIZE, momentsSsrPlugin } from "../ssr.tsx";

function captureMomentsPage(): {
  page: SsrPageDefinition;
  navItem: { label: string; path: string; activePatterns?: RegExp[] };
} {
  let capturedPage: SsrPageDefinition | null = null;
  let capturedNav: { label: string; path: string; activePatterns?: RegExp[] } | null = null;
  const mockSsr = {
    addNavItem(fn: (site: unknown) => { label: string; path: string; activePatterns?: RegExp[] }) {
      capturedNav = fn({ t: (k: string) => k });
      return () => {};
    },
    addPage(def: SsrPageDefinition) {
      capturedPage = def;
      return () => {};
    },
  };
  momentsSsrPlugin.apply(
    {
      require: () => mockSsr,
      service: () => undefined,
      onDispose: () => {},
    } as never,
    {} as never,
  );
  return { page: capturedPage!, navItem: capturedNav! };
}

function createFakeDb(total: number, rows: Array<Record<string, unknown>>) {
  const seenBinds: unknown[][] = [];
  const db = {
    prepare(sql: string) {
      return {
        _sql: sql,
        _args: [] as unknown[],
        bind(...args: unknown[]) {
          this._args = args;
          seenBinds.push(args);
          return this;
        },
      };
    },
    async batch(stmts: Array<{ _sql: string }>) {
      return stmts.map((stmt) =>
        stmt._sql.includes("COUNT(*)") ? { results: [{ total }] } : { results: rows },
      );
    },
  };
  return { db, seenBinds };
}

describe("moments SSR pagination", () => {
  test("matches /moments, /moments/page/:page, rejects invalid pages, and sets nav activePatterns", () => {
    const { page, navItem } = captureMomentsPage();
    expect(page.match("/moments")).toEqual({});
    expect(page.match("/moments/page/2")).toEqual({ page: "2" });
    expect(page.match("/moments/page/0")).toBeNull();
    expect(page.match("/moments/page/abc")).toBeNull();
    expect(page.match("/other")).toBeNull();
    expect(navItem.activePatterns?.some((re) => re.test("/moments/page/2"))).toBe(true);
    expect(navItem.activePatterns?.some((re) => re.test("/moments"))).toBe(true);
  });

  test("load supports path param and ?page= query param with MOMENTS_PAGE_SIZE offset", async () => {
    const { page } = captureMomentsPage();
    const { db, seenBinds } = createFakeDb(45, [
      {
        id: 21,
        author_id: 1,
        content_md: "Page 2 moment",
        rendered_html: "<p>Page 2 moment</p>",
        media_json: "[]",
        translations_json: "{}",
        created_at: "2026-12-19T00:00:00.000Z",
        updated_at: "2026-12-19T00:00:00.000Z",
        display_name: "Alice",
        avatar_url: null,
      },
    ]);

    const loaded = await page.load(
      {
        db: db as never,
        preloadedSite: {
          siteName: "Rin",
          siteDescription: "",
          siteAvatar: "",
          siteFavicon: "",
          pageSize: 10,
          i18n: { defaultLocale: "en", enabledLocales: ["en"], showUntranslatedInList: false },
          modules: { moments: true },
        } as never,
        url: new URL("https://blog.example/moments?page=2"),
      } as never,
      { page: "2" },
    );

    expect(loaded).not.toBeNull();
    const data = loaded!.data as { page: number; pageSize: number };
    expect(seenBinds[0]).toEqual([MOMENTS_PAGE_SIZE, MOMENTS_PAGE_SIZE]);
    expect(data.page).toBe(2);
    expect(data.pageSize).toBe(MOMENTS_PAGE_SIZE);

    let capturedModel: { total?: number; page?: number; pageSize?: number } | null = null;
    const t = createTranslator("en");
    const site = {
      locale: "en" as const,
      defaultLocale: "en" as const,
      t,
    };
    const renderCtxBase = {
      data: loaded!.data,
      site: site as never,
      slots: {},
      url: new URL("https://blog.example/moments/page/2"),
      renderIsland: () => null,
      render: { origin: "https://blog.example", pathname: "/moments/page/2" },
    };

    page.render({
      ...renderCtxBase,
      theme: {
        Layout: ({ children }: { children: unknown }) => children,
        pages: {
          Moments: ({ model }: { model: { total?: number; page?: number; pageSize?: number } }) => {
            capturedModel = model;
            return "themed";
          },
        },
      } as never,
    });
    const model = capturedModel as { total?: number; page?: number; pageSize?: number } | null;
    expect(model?.total).toBe(45);
    expect(model?.page).toBe(2);
    expect(model?.pageSize).toBe(MOMENTS_PAGE_SIZE);

    // Fallback renderer emits prev/next pagination links
    const fallbackNode = page.render({
      ...renderCtxBase,
      theme: {
        Layout: ({ children }: { children: unknown }) => children,
        pages: {},
      } as never,
    });
    const html = await renderHtmlDocument(fallbackNode as never);
    expect(html).toContain('href="/moments"');
    expect(html).toContain('rel="prev"');
    expect(html).toContain('href="/moments/page/3"');
    expect(html).toContain('rel="next"');
  });

  test('needsEnhancer returns true when a moment contains data-rin-live="1"', () => {
    const { page } = captureMomentsPage();
    const makeData = (renderedHtml: string) => ({
      localizeMoments: () => ({
        items: [{ id: 1, media: [], renderedHtml }],
        total: 1,
      }),
    });
    const site = { locale: "en" };

    expect(page.needsEnhancer?.(makeData("<p>Plain text</p>"), site as never)).toBe(false);
    expect(
      page.needsEnhancer?.(makeData('<div data-rin-live="1">Live widget</div>'), site as never),
    ).toBe(true);
  });

  test("GET /v1/moments/:id returns 404 when moments table is missing", async () => {
    const missingDb = {
      prepare() {
        return {
          bind() {
            return this;
          },
          async first() {
            throw new Error("D1_ERROR: no such table: moments");
          },
        };
      },
    };
    const app = new Router<ServerEnv>();
    app.onError(handleAppError);
    app.use("*", async (c, next) => {
      c.set("rawDb" as never, missingDb as never);
      await next();
    });
    app.route("/v1/moments", createMomentsRoutes());
    const execCtx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
    const res = await app.fetch(
      new Request("https://blog.example/v1/moments/1"),
      {} as never,
      execCtx,
    );
    expect(res.status).toBe(404);
  });
});
