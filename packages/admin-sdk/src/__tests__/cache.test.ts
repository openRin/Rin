import { afterEach, describe, expect, test } from "bun:test";
import {
  cachedFetch,
  clearCache,
  getCacheEntry,
  invalidateCache,
  patchCache,
  peekCache,
  setCache,
} from "../lib/cache.ts";

function deferred<T>() {
  let resolve!: (val: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

afterEach(() => {
  clearCache();
});

describe("admin-sdk cache", () => {
  test("concurrent force: true supersedes earlier in-flight fetch without clobbering", async () => {
    const d1 = deferred<{ data: string; etag: string }>();
    const d2 = deferred<{ data: string; etag: string }>();

    const p1 = cachedFetch("k", () => d1.promise);
    const p2 = cachedFetch("k", () => d2.promise, { force: true });

    d2.resolve({ data: "fresh", etag: "e2" });
    expect(await p2).toBe("fresh");
    expect(peekCache("k")).toBe("fresh");

    d1.resolve({ data: "stale", etag: "e1" });
    expect(await p1).toBe("stale");
    expect(peekCache("k")).toBe("fresh");
  });

  test("invalidateCache mid-fetch prevents stale writeback and retries 304 cleanly", async () => {
    setCache("item", "v1", "e1");
    const d1 = deferred<{ data?: string; etag: string | null; notModified?: boolean }>();
    const p1 = cachedFetch("item", () => d1.promise, { ttlMs: 0 });

    invalidateCache("item");
    expect(peekCache("item")).toBeUndefined();

    d1.resolve({ data: "v1-late", etag: "e1" });
    expect(await p1).toBe("v1-late");
    expect(peekCache("item")).toBeUndefined();

    let calls = 0;
    const d2 = deferred<{ data?: string; etag: string | null; notModified?: boolean }>();
    const p2 = cachedFetch(
      "item",
      (etag) => {
        calls += 1;
        if (calls === 1) return d2.promise;
        expect(etag).toBeNull();
        return Promise.resolve({ data: "v2", etag: "e2" });
      },
      { ttlMs: 0 },
    );
    invalidateCache("item");
    d2.resolve({ etag: "e1", notModified: true });
    expect(await p2).toBe("v2");
    expect(getCacheEntry("item")?.etag).toBe("e2");
  });

  test("patchCache and setCache mid-fetch revoke stale in-flight writeback", async () => {
    setCache("list", ["a"]);
    const d = deferred<{ data: string[]; etag: string | null }>();
    const p = cachedFetch("list", () => d.promise, { ttlMs: 0 });

    patchCache<string[]>("list", (prev) => [...prev, "b"]);
    d.resolve({ data: ["a"], etag: null });
    await p;
    expect(peekCache<string[]>("list")).toEqual(["a", "b"]);

    const d2 = deferred<{ data: string[]; etag: string | null }>();
    const p2 = cachedFetch("list", () => d2.promise, { ttlMs: 0 });
    setCache("list", ["c"]);
    d2.resolve({ data: ["stale"], etag: null });
    await p2;
    expect(peekCache<string[]>("list")).toEqual(["c"]);
  });
});
