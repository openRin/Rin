import { beforeEach, describe, expect, test } from "bun:test";
import type { RinEnv } from "@openrin/server/bindings";
import {
  invalidateEdgeEpoch,
  matchEdgePage,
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
});
