import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { RinEnv } from "@openrin/server/bindings";
import {
  buildServedCacheResponse,
  invalidateEdgeEpoch,
  matchEdgePage,
  normalizeCacheUrl,
  resetEdgeCacheStateForTests,
  storeEdgePage,
} from "../edge-cache.ts";

function installMockEdgeCache() {
  const cacheStore = new Map<string, Response>();
  const originalCaches = (globalThis as { caches?: unknown }).caches;
  (globalThis as { caches: unknown }).caches = {
    default: {
      match: async (req: Request) => cacheStore.get(req.url)?.clone() ?? null,
      put: async (req: Request, res: Response) => {
        const text = await res.text();
        cacheStore.set(req.url, new Response(text, { status: res.status, headers: res.headers }));
      },
      delete: async (req: Request) => cacheStore.delete(req.url),
    },
  };
  return {
    cacheStore,
    restore: () => {
      (globalThis as { caches?: unknown }).caches = originalCaches;
    },
  };
}

describe("PoP Edge Cache (caches.default) & Epoch Sync", () => {
  let restoreCaches: (() => void) | null = null;

  beforeEach(() => {
    resetEdgeCacheStateForTests();
  });

  afterEach(() => {
    restoreCaches?.();
    restoreCaches = null;
  });

  test("stores and serves PoP cache hits for canonical URLs", async () => {
    const mock = installMockEdgeCache();
    restoreCaches = mock.restore;

    const pending: Promise<unknown>[] = [];
    const waitUntil = (p: Promise<unknown>) => {
      pending.push(p);
    };

    const htmlRes = new Response("<html><body>Hello Rin</body></html>", {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "X-Rin-Cache-Epoch": "1",
      },
    });

    const servedMiss = storeEdgePage("https://blog.example.com/", htmlRes, waitUntil);
    expect(servedMiss.headers.get("X-Rin-Cache")).toBe("MISS");
    expect(await servedMiss.text()).toBe("<html><body>Hello Rin</body></html>");
    await Promise.all(pending);

    expect(mock.cacheStore.has("https://blog.example.com/")).toBe(true);

    // Tracking query string resolves to the same canonical cache key
    const hit = await matchEdgePage("https://blog.example.com/?utm_source=test");
    expect(hit).not.toBeNull();
    expect(hit?.fresh).toBe(true);
    expect(hit?.cacheStatus).toBe("HIT");
    expect(await hit?.response.text()).toBe("<html><body>Hello Rin</body></html>");
  });

  test("invalidateEdgeEpoch writes epoch marker and rejects stale entries", async () => {
    const mock = installMockEdgeCache();
    restoreCaches = mock.restore;

    const pending: Promise<unknown>[] = [];
    const waitUntil = (p: Promise<unknown>) => {
      pending.push(p);
    };

    storeEdgePage(
      "https://blog.example.com/post/hello",
      new Response("<html><body>Old</body></html>", {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8", "X-Rin-Cache-Epoch": "1" },
      }),
      waitUntil,
    );
    await Promise.all(pending);

    pending.length = 0;
    await invalidateEdgeEpoch("https://blog.example.com", 2, waitUntil);
    await Promise.all(pending);

    resetEdgeCacheStateForTests();
    const staleHit = await matchEdgePage("https://blog.example.com/post/hello");
    expect(staleHit).toBeNull();
  });

  test("serves HTML with must-revalidate + ETag, returns 304 on matching If-None-Match, and 200 after epoch bump", async () => {
    const mock = installMockEdgeCache();
    restoreCaches = mock.restore;

    const pending: Promise<unknown>[] = [];
    const waitUntil = (p: Promise<unknown>) => {
      pending.push(p);
    };

    const servedMiss = storeEdgePage(
      "https://blog.example.com/",
      new Response("<html><body>Theme A</body></html>", {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8", "X-Rin-Cache-Epoch": "1" },
      }),
      waitUntil,
    );
    expect(servedMiss.status).toBe(200);
    expect(servedMiss.headers.get("Cache-Control")).toBe(
      "public, max-age=60, stale-while-revalidate=600",
    );
    expect(servedMiss.headers.get("ETag")).toBe('W/"rin-e1"');
    await Promise.all(pending);

    const hit = await matchEdgePage("https://blog.example.com/");
    expect(hit).not.toBeNull();
    const revalidated = buildServedCacheResponse(
      hit!.response.clone(),
      hit!.cacheStatus,
      new Request("https://blog.example.com/", {
        headers: { "If-None-Match": 'W/"rin-e1"' },
      }),
    );
    expect(revalidated.status).toBe(304);
    expect(revalidated.headers.get("ETag")).toBe('W/"rin-e1"');

    const bypassedForAuthor = buildServedCacheResponse(
      hit!.response.clone(),
      hit!.cacheStatus,
      new Request("https://blog.example.com/", {
        headers: {
          Cookie: "rin_d1_bm=bookmark-1",
          "If-None-Match": 'W/"rin-e1"',
        },
      }),
    );
    expect(bypassedForAuthor.status).toBe(200);
    expect(bypassedForAuthor.headers.get("Cache-Control")).toBe(
      "private, no-cache, must-revalidate",
    );

    await invalidateEdgeEpoch("https://blog.example.com", 2);
    resetEdgeCacheStateForTests();
    const afterSwitch = await matchEdgePage("https://blog.example.com/");
    expect(afterSwitch).toBeNull();

    const freshRes = storeEdgePage(
      "https://blog.example.com/",
      new Response("<html><body>Theme B</body></html>", {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8", "X-Rin-Cache-Epoch": "2" },
      }),
      undefined,
      new Request("https://blog.example.com/", {
        headers: { "If-None-Match": 'W/"rin-e1"' },
      }),
    );
    expect(freshRes.status).toBe(200);
    expect(freshRes.headers.get("ETag")).toBe('W/"rin-e2"');
    expect(await freshRes.text()).toBe("<html><body>Theme B</body></html>");
  });

  test("worker bypasses edge cache for rin_d1_bm or RIN_DISABLE_EDGE_CACHE, rejects non-GET/HEAD with 405, and supports HEAD", async () => {
    const mock = installMockEdgeCache();
    restoreCaches = mock.restore;

    await mock.cacheStore.set(
      "https://blog.example.com/",
      new Response("<html><body>Cached</body></html>", {
        status: 200,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "X-Rin-Cache-Epoch": "1",
          "X-Rin-Cached-At": String(Date.now()),
        },
      }),
    );

    const { default: worker } = await import("../../worker.ts");
    let dbTouched = false;
    const baseEnv = {
      DB: {
        prepare() {
          dbTouched = true;
          throw new Error("ssr-ran");
        },
      } as unknown as D1Database,
    } as unknown as RinEnv;

    const postRes = await worker.fetch(
      new Request("https://blog.example.com/wp-login.php", { method: "POST" }),
      baseEnv,
    );
    expect(postRes.status).toBe(405);
    expect(postRes.headers.get("Allow")).toBe("GET, HEAD");
    expect(dbTouched).toBe(false);

    const headRes = await worker.fetch(
      new Request("https://blog.example.com/?utm_source=twitter", { method: "HEAD" }),
      baseEnv,
    );
    expect(headRes.status).toBe(200);
    expect(await headRes.text()).toBe("");
    expect(dbTouched).toBe(false);

    dbTouched = false;
    try {
      await worker.fetch(
        new Request("https://blog.example.com/", {
          headers: { Cookie: "rin_d1_bm=bookmark-1" },
        }),
        baseEnv,
      );
    } catch {
      // Expected from mock DB
    }
    expect(dbTouched).toBe(true);

    dbTouched = false;
    try {
      await worker.fetch(new Request("https://blog.example.com/"), {
        ...baseEnv,
        RIN_DISABLE_EDGE_CACHE: "true",
      });
    } catch {
      // Expected from mock DB
    }
    expect(dbTouched).toBe(true);
  });

  test("normalizeCacheUrl strips tracking params while preserving ?page=N and /search?q=", () => {
    expect(
      normalizeCacheUrl("https://blog.example.com/?utm_source=x&fbclid=y#top").toString(),
    ).toBe("https://blog.example.com/");
    expect(normalizeCacheUrl("https://blog.example.com/?page=1&utm=1").toString()).toBe(
      "https://blog.example.com/",
    );
    expect(normalizeCacheUrl("https://blog.example.com/?page=2&utm=1").toString()).toBe(
      "https://blog.example.com/?page=2",
    );
    expect(normalizeCacheUrl("https://blog.example.com/en/search?q=rin&utm=1").toString()).toBe(
      "https://blog.example.com/en/search?q=rin",
    );
  });

  test("storeEdgePage clones response before returning body to caller and 304 cancels unused stream", async () => {
    const mock = installMockEdgeCache();
    restoreCaches = mock.restore;

    const pending: Promise<unknown>[] = [];
    const res = storeEdgePage(
      "https://blog.example.com/rss.xml?utm_source=feed",
      new Response("<rss>ok</rss>", {
        status: 200,
        headers: {
          "Content-Type": "application/rss+xml; charset=utf-8",
          "X-Rin-Cache-Epoch": "1",
        },
      }),
      (p) => pending.push(p),
    );
    expect(await res.text()).toBe("<rss>ok</rss>");
    expect(res.headers.get("Cache-Control")).toBe(
      "public, max-age=300, stale-while-revalidate=600",
    );
    await Promise.all(pending);

    const hit = await matchEdgePage("https://blog.example.com/rss.xml");
    expect(hit).not.toBeNull();
    expect(await hit!.response.text()).toBe("<rss>ok</rss>");

    let canceled = false;
    const stream = new ReadableStream({
      cancel() {
        canceled = true;
      },
    });
    const r304 = buildServedCacheResponse(
      new Response(stream, { status: 200, headers: { "X-Rin-Cache-Epoch": "1" } }),
      "HIT",
      new Request("https://blog.example.com/", { headers: { "If-None-Match": 'W/"rin-e1"' } }),
    );
    expect(r304.status).toBe(304);
    await Promise.resolve();
    expect(canceled).toBe(true);
  });

  test("applyPublicPageHeaders emits ETag and X-Rin-Cache-Epoch when initialized", async () => {
    const { applyPublicPageHeaders } = await import("../render-context.ts");

    const uninitHeaders = new Headers();
    applyPublicPageHeaders(uninitHeaders, false, 3);
    expect(uninitHeaders.get("Cache-Control")).toBe("no-store");
    expect(uninitHeaders.get("ETag")).toBeNull();
    expect(uninitHeaders.get("X-Rin-Cache-Epoch")).toBeNull();

    const initHeaders = new Headers();
    applyPublicPageHeaders(initHeaders, true, 5);
    expect(initHeaders.get("Cache-Control")).toBe("public, max-age=60, stale-while-revalidate=600");
    expect(initHeaders.get("ETag")).toBe('W/"rin-e5"');
    expect(initHeaders.get("X-Rin-Cache-Epoch")).toBe("5");
  });

  test("SSR responses propagate cacheEpoch so creating a listed page invalidates cached nav across all pages", async () => {
    const { Database } = await import("bun:sqlite");
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    const { createSqliteD1Mock } = await import(
      "../../../../../packages/server/src/__tests__/d1-mock.ts"
    );
    const { invalidateIsolateCaches } = await import("../isolate-cache.ts");
    const { default: worker } = await import("../../worker.ts");

    const mock = installMockEdgeCache();
    restoreCaches = mock.restore;
    invalidateIsolateCaches();

    const sqlite = new Database(":memory:");
    for (const file of [
      "0000_init.sql",
      "0001_moment_translations.sql",
      "0002_entry_translation_order.sql",
      "0003_analytics_timeseries.sql",
      "0004_default_show_untranslated.sql",
      "0005_media_variants.sql",
    ]) {
      sqlite.exec(
        readFileSync(
          resolve(import.meta.dir, "../../../../../packages/db/migrations", file),
          "utf8",
        ),
      );
    }
    const now = new Date().toISOString();
    sqlite
      .prepare(
        "INSERT INTO users (id, username, display_name, password_hash, role, status, created_at, updated_at) VALUES (1, 'admin', 'Admin', 'hash', 'admin', 'active', ?, ?)",
      )
      .run(now, now);
    sqlite
      .prepare(
        "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES ('site.initialized', 'true', 1, ?), ('site.name', '\"Rin\"', 1, ?), ('i18n.config', '{\"defaultLocale\":\"en\",\"enabledLocales\":[\"en\"],\"localePrefixMode\":\"prefix-except-default\",\"showUntranslatedInList\":true}', 1, ?), ('cache.epoch', '1', 1, ?)",
      )
      .run(now, now, now, now);

    const db = createSqliteD1Mock(sqlite);
    const env = { DB: db } as unknown as RinEnv;
    const pending: Promise<unknown>[] = [];
    const execCtx = {
      waitUntil: (p: Promise<unknown>) => pending.push(p),
    } as unknown as ExecutionContext;

    const firstHome = await worker.fetch(new Request("https://blog.example.com/"), env, execCtx);
    await Promise.all(pending.splice(0));
    expect(firstHome.status).toBe(200);
    expect(firstHome.headers.get("X-Rin-Cache-Epoch")).toBe("1");
    expect(firstHome.headers.get("ETag")).toBe('W/"rin-e1"');
    const firstHtml = await firstHome.text();
    expect(firstHtml).not.toContain('href="/about"');

    // Simulate creating a published, listed page + bumping cache_epoch to 2 in D1
    sqlite
      .prepare(
        "INSERT INTO entries (id, slug, type, status, listed, author_id, published_at, created_at, updated_at) VALUES (10, 'about', 'page', 'published', 1, 1, ?, ?, ?)",
      )
      .run(now, now, now);
    sqlite
      .prepare(
        "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, plain_text, toc_json, features_json, sort_order, updated_at) VALUES (10, 'en', 'About', 'About page', 'Hello', '<p>Hello</p>', 'Hello', '[]', '{}', 0, ?)",
      )
      .run(now);
    sqlite
      .prepare(
        "UPDATE site_settings SET value_json = '2', updated_at = ? WHERE key = 'cache.epoch'",
      )
      .run(now);

    invalidateIsolateCaches();
    await invalidateEdgeEpoch("https://blog.example.com", 2);

    const aboutRes = await worker.fetch(
      new Request("https://blog.example.com/about"),
      env,
      execCtx,
    );
    await Promise.all(pending.splice(0));
    expect(aboutRes.status).toBe(200);
    expect(aboutRes.headers.get("X-Rin-Cache-Epoch")).toBe("2");
    expect(aboutRes.headers.get("ETag")).toBe('W/"rin-e2"');
    expect(await aboutRes.text()).toContain('href="/about"');

    const homeAfterPage = await worker.fetch(
      new Request("https://blog.example.com/", {
        headers: { "If-None-Match": 'W/"rin-e1"' },
      }),
      env,
      execCtx,
    );
    await Promise.all(pending.splice(0));
    expect(homeAfterPage.status).toBe(200);
    expect(homeAfterPage.headers.get("X-Rin-Cache-Epoch")).toBe("2");
    expect(homeAfterPage.headers.get("ETag")).toBe('W/"rin-e2"');
    expect(await homeAfterPage.text()).toContain('href="/about"');
  });
});
