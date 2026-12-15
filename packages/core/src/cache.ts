export function buildEdgeCacheKey(requestUrl: string, cacheEpoch: number): Request {
  const url = new URL(requestUrl);
  url.searchParams.set("__rin_epoch", String(cacheEpoch));
  return new Request(url.toString(), { method: "GET" });
}

export function createPublicCacheHeaders(options?: {
  maxAge?: number;
  sMaxAge?: number;
  swr?: number;
  cacheEpoch?: number;
}): Record<string, string> {
  const maxAge = options?.maxAge ?? 60;
  const sMaxAge = options?.sMaxAge ?? 300;
  const swr = options?.swr ?? 600;
  const headers: Record<string, string> = {
    "Cache-Control": `public, max-age=${maxAge}, s-maxage=${sMaxAge}, stale-while-revalidate=${swr}`,
  };
  if (options?.cacheEpoch !== undefined) {
    headers["X-Rin-Cache-Epoch"] = String(options.cacheEpoch);
  }
  return headers;
}

export async function purgeUrlsFromEdgeCache(urls: string[]): Promise<void> {
  if (typeof caches === "undefined" || !("default" in caches)) {
    return;
  }

  const cache = (caches as unknown as { default: Cache }).default;
  await Promise.all(
    urls.map(async (url) => {
      try {
        await cache.delete(new Request(url, { method: "GET" }));
      } catch {
        // Cache API deletion is best-effort
      }
    }),
  );
}
