import { beforeEach, describe, expect, test } from "bun:test";
import type { RinEnv } from "@openrin/server/bindings";
import {
  buildServedCacheResponse,
  invalidateEdgeEpoch,
  matchEdgePage,
  normalizeCacheUrl,
  resetEdgeCacheStateForTests,
  storeEdgePage,
} from "../edge-cache.ts";

function createMockKv() {
  const store = new Map<string, string>();
  return {
    store,
    get: async (key: string, type?: string) => {
      const raw = store.get(key);
      if (raw === undefined) return null;
      return type === "json" ? JSON.parse(raw) : raw;
    },
    put: async (key: string, value: string) => {
      store.set(key, value);
    },
    delete: async (key: string) => {
      store.delete(key);
    },
    list: async () => ({ keys: [], list_complete: true, cacheStatus: null }),
    getWithMetadata: async () => ({ value: null, metadata: null, cacheStatus: null }),
  };
}

describe("KV-backed Edge Cache L2 & Epoch Sync", () => {
  beforeEach(() => {
    resetEdgeCacheStateForTests();
  });

  test("stores and serves KV L2 hits for cacheable URLs and skips arbitrary query strings", async () => {
    const kv = createMockKv();
    const env = {
      DB: {} as D1Database,
      MY_CUSTOM_KV: kv as unknown as KVNamespace,
    } as unknown as RinEnv;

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

    const servedMiss = storeEdgePage("https://blog.example.com/", htmlRes, waitUntil, env);
    expect(servedMiss.headers.get("X-Rin-Cache")).toBe("MISS");
    await Promise.all(pending);

    expect(kv.store.has("rin:page:https://blog.example.com/")).toBe(true);

    // Arbitrary query string should NOT be written to KV
    pending.length = 0;
    storeEdgePage(
      "https://blog.example.com/?utm_source=test",
      new Response("<html><body>Tracked</body></html>", {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8", "X-Rin-Cache-Epoch": "1" },
      }),
      waitUntil,
      env,
    );
    await Promise.all(pending);
    expect(kv.store.has("rin:page:https://blog.example.com/?utm_source=test")).toBe(false);

    // ?page=2 SHOULD be written to KV
    pending.length = 0;
    storeEdgePage(
      "https://blog.example.com/?page=2",
      new Response("<html><body>Page 2</body></html>", {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8", "X-Rin-Cache-Epoch": "1" },
      }),
      waitUntil,
      env,
    );
    await Promise.all(pending);
    expect(kv.store.has("rin:page:https://blog.example.com/?page=2")).toBe(true);

    // Simulate another PoP (reset isolate state) hitting KV L2
    resetEdgeCacheStateForTests();
    const hit = await matchEdgePage("https://blog.example.com/", env);
    expect(hit).not.toBeNull();
    expect(hit?.fresh).toBe(true);
    expect(hit?.cacheStatus).toBe("HIT-KV");
    expect(await hit?.response.text()).toBe("<html><body>Hello Rin</body></html>");
  });

  test("invalidateEdgeEpoch writes epoch marker to KV and rejects stale KV entries across PoPs", async () => {
    const kv = createMockKv();
    const env = {
      DB: {} as D1Database,
      CACHE_KV: kv as unknown as KVNamespace,
    };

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
      env,
    );
    await Promise.all(pending);

    pending.length = 0;
    invalidateEdgeEpoch("https://blog.example.com", 2, waitUntil, env);
    await Promise.all(pending);

    // Simulate cold PoP reading KV epoch marker
    resetEdgeCacheStateForTests();
    const staleHit = await matchEdgePage("https://blog.example.com/post/hello", env);
    expect(staleHit).toBeNull();
  });

  test("gracefully degrades when KV is unbound or throws", async () => {
    const brokenKv = {
      get: async () => {
        throw new Error("KV read error");
      },
      put: async () => {
        throw new Error("KV write error");
      },
      delete: async () => {},
      list: async () => ({ keys: [], list_complete: true, cacheStatus: null }),
      getWithMetadata: async () => ({ value: null, metadata: null, cacheStatus: null }),
    };

    const env = {
      DB: {} as D1Database,
      CACHE_KV: brokenKv as unknown as KVNamespace,
    };

    const pending: Promise<unknown>[] = [];
    const res = storeEdgePage(
      "https://blog.example.com/",
      new Response("<html><body>Ok</body></html>", {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8", "X-Rin-Cache-Epoch": "1" },
      }),
      (p) => pending.push(p),
      env,
    );
    expect(res.headers.get("X-Rin-Cache")).toBe("MISS");
    await Promise.all(pending);

    const match = await matchEdgePage("https://blog.example.com/", env);
    expect(match).toBeNull();
  });

  test("serves HTML with must-revalidate + ETag, returns 304 on matching If-None-Match, and 200 after epoch bump", async () => {
    const kv = createMockKv();
    const env = {
      DB: {} as D1Database,
      CACHE_KV: kv as unknown as KVNamespace,
    } as unknown as RinEnv;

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
      env,
    );
    expect(servedMiss.status).toBe(200);
    expect(servedMiss.headers.get("Cache-Control")).toBe(
      "public, max-age=60, stale-while-revalidate=600",
    );
    expect(servedMiss.headers.get("ETag")).toBe('W/"rin-e1"');
    await Promise.all(pending);

    const hit = await matchEdgePage("https://blog.example.com/", env);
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

    // Await invalidation without waitUntil and verify epoch 2 invalidates old KV entry
    await invalidateEdgeEpoch("https://blog.example.com", 2, undefined, env);
    resetEdgeCacheStateForTests();
    const afterSwitch = await matchEdgePage("https://blog.example.com/", env);
    expect(afterSwitch).toBeNull();

    const freshRes = storeEdgePage(
      "https://blog.example.com/",
      new Response("<html><body>Theme B</body></html>", {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8", "X-Rin-Cache-Epoch": "2" },
      }),
      undefined,
      env,
      new Request("https://blog.example.com/", {
        headers: { "If-None-Match": 'W/"rin-e1"' },
      }),
    );
    expect(freshRes.status).toBe(200);
    expect(freshRes.headers.get("ETag")).toBe('W/"rin-e2"');
    expect(await freshRes.text()).toBe("<html><body>Theme B</body></html>");
  });

  test("worker bypasses edge cache for rin_d1_bm or RIN_DISABLE_EDGE_CACHE, rejects non-GET/HEAD with 405, and supports HEAD", async () => {
    const kv = createMockKv();
    await kv.put(
      "rin:page:https://blog.example.com/",
      JSON.stringify({
        html: "<html><body>Cached</body></html>",
        cacheEpoch: 1,
        cachedAt: Date.now(),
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
      CACHE_KV: kv as unknown as KVNamespace,
    } as unknown as RinEnv;

    // POST to SSR route returns 405 without touching D1
    dbTouched = false;
    const postRes = await worker.fetch(
      new Request("https://blog.example.com/wp-login.php", { method: "POST" }),
      baseEnv,
    );
    expect(postRes.status).toBe(405);
    expect(postRes.headers.get("Allow")).toBe("GET, HEAD");
    expect(dbTouched).toBe(false);

    // HEAD reuses GET cache and returns empty body
    const headRes = await worker.fetch(
      new Request("https://blog.example.com/?utm_source=twitter", { method: "HEAD" }),
      baseEnv,
    );
    expect(headRes.status).toBe(200);
    expect(await headRes.text()).toBe("");
    expect(dbTouched).toBe(false);

    // With rin_d1_bm cookie, worker must bypass edge cache and hit SSR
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

    // With RIN_DISABLE_EDGE_CACHE=true, worker must bypass edge cache and hit SSR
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
    const cacheStore = new Map<string, Response>();
    const originalCaches = (globalThis as { caches?: unknown }).caches;
    (globalThis as { caches: unknown }).caches = {
      default: {
        match: async (req: Request) => cacheStore.get(req.url)?.clone() ?? null,
        put: async (req: Request, res: Response) => {
          // Consume body to prove edgeClone was not already consumed by caller
          const text = await res.text();
          cacheStore.set(req.url, new Response(text, { status: res.status, headers: res.headers }));
        },
        delete: async (req: Request) => cacheStore.delete(req.url),
      },
    };

    try {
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

      // Canonical key stored in caches.default without ?utm_source=feed
      const hit = await matchEdgePage("https://blog.example.com/rss.xml");
      expect(hit).not.toBeNull();
      expect(await hit!.response.text()).toBe("<rss>ok</rss>");

      // 304 cancels source body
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
    } finally {
      (globalThis as { caches?: unknown }).caches = originalCaches;
    }
  });
});
