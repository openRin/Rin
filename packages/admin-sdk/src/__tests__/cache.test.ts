/// <reference types="bun" />
import { afterEach, describe, expect, test } from "bun:test";
import {
  cachedFetch,
  clearCache,
  getCacheEntry,
  invalidateCache,
  patchCache,
  peekCache,
} from "../lib/cache.ts";

describe("Admin client cache", () => {
  afterEach(clearCache);

  test("reuses fresh TTL cache and deduplicates concurrent in-flight requests", async () => {
    let calls = 0;
    const fetcher = async () => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 10));
      return { data: { siteName: "Rin" }, etag: 'W/"1"' };
    };

    const [a, b] = await Promise.all([
      cachedFetch("/api/v1/admin/settings", fetcher, { ttlMs: 60_000 }),
      cachedFetch("/api/v1/admin/settings", fetcher, { ttlMs: 60_000 }),
    ]);

    expect(calls).toBe(1);
    expect(a.siteName).toBe("Rin");
    expect(b.siteName).toBe("Rin");

    const c = await cachedFetch("/api/v1/admin/settings", fetcher, { ttlMs: 60_000 });
    expect(calls).toBe(1);
    expect(c.siteName).toBe("Rin");
    expect(peekCache<{ siteName: string }>("/api/v1/admin/settings")?.siteName).toBe("Rin");
  });

  test("revalidates with ETag and reuses cached payload on 304 Not Modified", async () => {
    let seenEtag: string | null = null;

    await cachedFetch(
      "/api/v1/site",
      async (etag) => {
        seenEtag = etag;
        return { data: { siteName: "Rin" }, etag: 'W/"site-e1"' };
      },
      { ttlMs: 0 },
    );
    expect(seenEtag).toBeNull();

    const second = await cachedFetch<{ siteName: string }>(
      "/api/v1/site",
      async (etag) => {
        seenEtag = etag;
        return { notModified: true, etag: 'W/"site-e1"' };
      },
      { ttlMs: 0 },
    );
    expect(seenEtag as string | null).toBe('W/"site-e1"');
    expect(second.siteName).toBe("Rin");
  });

  test("patchCache updates data incrementally and clears stale ETag", async () => {
    await cachedFetch(
      "/api/v1/admin/settings",
      async () => ({ data: { siteName: "Old", pageSize: 10 }, etag: 'W/"s-1"' }),
      { ttlMs: 60_000 },
    );

    patchCache<{ siteName: string; pageSize: number }>("/api/v1/admin/settings", (prev) => ({
      ...prev,
      siteName: "New",
    }));

    const entry = getCacheEntry<{ siteName: string; pageSize: number }>("/api/v1/admin/settings");
    expect(entry?.data).toEqual({ siteName: "New", pageSize: 10 });
    expect(entry?.etag).toBeNull();

    invalidateCache("/api/v1/admin/");
    expect(peekCache("/api/v1/admin/settings")).toBeUndefined();
  });
});
