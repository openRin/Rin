export interface EdgeCacheMatchResult {
  response: Response;
  fresh: boolean;
  cacheStatus: "HIT" | "STALE";
}

interface EpochMarkerPayload {
  cacheEpoch: number;
  invalidatedAt: number;
}

const EDGE_FRESH_MS = 60_000;
const EDGE_STALE_MS = 600_000;
const EPOCH_PATH = "/__rin_meta/epoch";
const LOCALE_PREFIX_RE = /^\/[a-z]{2}(?:-[a-z]{2})?(?=\/|$)/i;

let isolateKnownEpoch = 0;
let isolateInvalidatedAt = 0;

export function resetEdgeCacheStateForTests(): void {
  isolateKnownEpoch = 0;
  isolateInvalidatedAt = 0;
}

function getDefaultEdgeCache(): Cache | null {
  if (typeof caches !== "undefined" && "default" in caches) {
    return (caches as unknown as { default: Cache }).default;
  }
  return null;
}

export function normalizeCacheUrl(requestUrl: string): URL {
  const url = new URL(requestUrl);
  url.hash = "";
  const strippedPath = url.pathname.replace(LOCALE_PREFIX_RE, "") || "/";
  if (strippedPath === "/search") {
    const q = url.searchParams.get("q")?.trim() ?? "";
    url.search = q ? `?q=${encodeURIComponent(q)}` : "";
    return url;
  }
  const page = url.searchParams.get("page")?.trim() ?? "";
  url.search = /^[1-9]\d{0,4}$/.test(page) && page !== "1" ? `?page=${page}` : "";
  return url;
}

function buildPageCacheKey(requestUrl: string): Request {
  const url = normalizeCacheUrl(requestUrl);
  return new Request(`${url.origin}${url.pathname}${url.search}`, { method: "GET" });
}

function buildEpochMarkerKey(origin: string): Request {
  return new Request(`${origin}${EPOCH_PATH}`, { method: "GET" });
}

async function readEpochMarker(edgeCache: Cache, origin: string): Promise<EpochMarkerPayload> {
  try {
    const markerRes = await edgeCache.match(buildEpochMarkerKey(origin));
    if (!markerRes) {
      return { cacheEpoch: 0, invalidatedAt: 0 };
    }
    const parsed = (await markerRes.json()) as Partial<EpochMarkerPayload>;
    return {
      cacheEpoch: typeof parsed.cacheEpoch === "number" ? parsed.cacheEpoch : 0,
      invalidatedAt: typeof parsed.invalidatedAt === "number" ? parsed.invalidatedAt : 0,
    };
  } catch {
    return { cacheEpoch: 0, invalidatedAt: 0 };
  }
}

export async function matchEdgePage(requestUrl: string): Promise<EdgeCacheMatchResult | null> {
  const edgeCache = getDefaultEdgeCache();
  if (!edgeCache) return null;

  const url = normalizeCacheUrl(requestUrl);
  const [cached, marker] = await Promise.all([
    edgeCache.match(buildPageCacheKey(requestUrl)),
    readEpochMarker(edgeCache, url.origin),
  ]);

  if (!cached) return null;

  const pageEpoch = Number.parseInt(cached.headers.get("x-rin-cache-epoch") ?? "0", 10) || 0;
  const cachedAt = Number.parseInt(cached.headers.get("x-rin-cached-at") ?? "0", 10) || 0;
  const activeEpoch = Math.max(isolateKnownEpoch, marker.cacheEpoch);
  const activeInvalidatedAt = Math.max(isolateInvalidatedAt, marker.invalidatedAt);

  if (pageEpoch >= activeEpoch && (cachedAt <= 0 || cachedAt >= activeInvalidatedAt)) {
    const age = cachedAt > 0 ? Date.now() - cachedAt : 0;
    if (age < EDGE_STALE_MS) {
      const fresh = age < EDGE_FRESH_MS;
      return {
        response: cached,
        fresh,
        cacheStatus: fresh ? "HIT" : "STALE",
      };
    }
  }

  return null;
}

export const PUBLIC_HTML_CACHE_CONTROL = "public, max-age=60, stale-while-revalidate=600";
export const PUBLIC_FEED_CACHE_CONTROL = "public, max-age=300, stale-while-revalidate=600";
export const BYPASS_HTML_CACHE_CONTROL = "private, no-cache, must-revalidate";

export function hasD1BookmarkCookie(request?: Request): boolean {
  const cookie = request?.headers.get("cookie") ?? "";
  return /(?:^|;\s*)rin_d1_bm=/.test(cookie);
}

export function matchesIfNoneMatch(headerVal: string | null | undefined, etag: string): boolean {
  if (!headerVal) return false;
  if (headerVal.trim() === "*") return true;
  const bare = etag.replace(/^W\//, "");
  return headerVal.split(",").some((part) => {
    const token = part.trim();
    return token === etag || token.replace(/^W\//, "") === bare;
  });
}

export function buildServedCacheResponse(
  source: Response,
  cacheStatus: "HIT" | "MISS" | "STALE",
  request?: Request,
): Response {
  const headers = new Headers(source.headers);
  const bypassBrowserCache = hasD1BookmarkCookie(request);
  headers.set("X-Rin-Cache", cacheStatus);
  headers.delete("X-Rin-Cached-At");
  headers.set(
    "Cache-Control",
    bypassBrowserCache
      ? BYPASS_HTML_CACHE_CONTROL
      : (headers.get("content-type") ?? "").includes("text/html")
        ? PUBLIC_HTML_CACHE_CONTROL
        : PUBLIC_FEED_CACHE_CONTROL,
  );

  const epoch = headers.get("x-rin-cache-epoch");
  const etag = headers.get("etag") ?? (epoch ? `W/"rin-e${epoch}"` : null);
  if (etag) {
    headers.set("ETag", etag);
    if (!bypassBrowserCache) {
      const ifNoneMatch = request?.headers.get("if-none-match");
      if (matchesIfNoneMatch(ifNoneMatch, etag)) {
        void source.body?.cancel().catch(() => {});
        return new Response(null, { status: 304, headers });
      }
    }
  }

  return new Response(source.body, {
    status: source.status,
    statusText: source.statusText,
    headers,
  });
}

export function storeEdgePage(
  requestUrl: string,
  response: Response,
  waitUntil?: (promise: Promise<unknown>) => void,
  request?: Request,
): Response {
  const edgeCache = getDefaultEdgeCache();
  const epochHeader = response.headers.get("x-rin-cache-epoch") ?? "1";
  const cacheEpoch = Number.parseInt(epochHeader, 10) || 1;
  const now = Date.now();

  if (cacheEpoch > isolateKnownEpoch) {
    isolateKnownEpoch = cacheEpoch;
  }

  const storedHeaders = new Headers(response.headers);
  storedHeaders.set("X-Rin-Cached-At", String(now));
  storedHeaders.set("X-Rin-Cache-Epoch", String(cacheEpoch));
  storedHeaders.set("Cache-Control", "public, max-age=600, s-maxage=600");

  const storedResponse = new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: storedHeaders,
  });

  const url = normalizeCacheUrl(requestUrl);
  const edgeClone = edgeCache ? storedResponse.clone() : null;

  if (edgeCache && edgeClone) {
    const putPromise = (async () => {
      try {
        const existingMarker = await readEpochMarker(edgeCache, url.origin);
        if (cacheEpoch < existingMarker.cacheEpoch) {
          await edgeClone.body?.cancel().catch(() => {});
          return;
        }
        await edgeCache.put(buildPageCacheKey(requestUrl), edgeClone);
        const markerPayload: EpochMarkerPayload = {
          cacheEpoch: Math.max(cacheEpoch, isolateKnownEpoch, existingMarker.cacheEpoch),
          invalidatedAt: Math.max(isolateInvalidatedAt, existingMarker.invalidatedAt),
        };
        await edgeCache.put(
          buildEpochMarkerKey(url.origin),
          new Response(JSON.stringify(markerPayload), {
            headers: {
              "Content-Type": "application/json",
              "Cache-Control": "public, max-age=600, s-maxage=600",
            },
          }),
        );
      } catch {
        // Cache API persistence is best-effort
      }
    })();
    if (waitUntil) {
      waitUntil(putPromise);
    } else {
      void putPromise;
    }
  }

  return buildServedCacheResponse(storedResponse, "MISS", request);
}

export function invalidateEdgeEpoch(
  origin: string,
  newEpoch?: number,
  waitUntil?: (promise: Promise<unknown>) => void,
): Promise<void> {
  const now = Date.now();
  isolateInvalidatedAt = Math.max(isolateInvalidatedAt, now);
  if (typeof newEpoch === "number" && Number.isFinite(newEpoch) && newEpoch > isolateKnownEpoch) {
    isolateKnownEpoch = newEpoch;
  }

  const edgeCache = getDefaultEdgeCache();
  if (!edgeCache) return Promise.resolve();

  const task = (async () => {
    const currentMarker = await readEpochMarker(edgeCache, origin);
    const nextEpoch = Math.max(
      isolateKnownEpoch,
      currentMarker.cacheEpoch,
      typeof newEpoch === "number" ? newEpoch : 0,
    );
    isolateKnownEpoch = nextEpoch;

    const epochPayload: EpochMarkerPayload = {
      cacheEpoch: nextEpoch,
      invalidatedAt: isolateInvalidatedAt,
    };

    await edgeCache
      .put(
        buildEpochMarkerKey(origin),
        new Response(JSON.stringify(epochPayload), {
          headers: {
            "Content-Type": "application/json",
            "Cache-Control": "public, max-age=600, s-maxage=600",
          },
        }),
      )
      .catch(() => {});
  })();

  if (waitUntil) {
    waitUntil(task);
  }
  return task;
}
