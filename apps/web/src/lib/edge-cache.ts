import type { RinEnv } from "@openrin/server/bindings";
import { resolveKvNamespace } from "@openrin/server/bindings";

export interface EdgeCacheMatchResult {
  response: Response;
  fresh: boolean;
  cacheStatus: "HIT" | "STALE" | "HIT-KV" | "STALE-KV";
}

interface EpochMarkerPayload {
  cacheEpoch: number;
  invalidatedAt: number;
}

interface KvCachedPage {
  html: string;
  status: number;
  contentType: string;
  cacheEpoch: number;
  cachedAt: number;
}

const EDGE_FRESH_MS = 60_000;
const EDGE_STALE_MS = 600_000;
const EPOCH_PATH = "/__rin_meta/epoch";
const KV_EPOCH_KEY = "rin:meta:epoch";
const KV_PAGE_PREFIX = "rin:page:";
const KV_EPOCH_MEM_TTL_MS = 5_000;
const MAX_KV_PAGE_BYTES = 256 * 1024;
const LOCALE_PREFIX_RE = /^\/[a-z]{2}(?:-[a-z]{2})?(?=\/|$)/i;

let isolateKnownEpoch = 0;
let isolateInvalidatedAt = 0;
let kvEpochFetchedAt = 0;

export function resetEdgeCacheStateForTests(): void {
  isolateKnownEpoch = 0;
  isolateInvalidatedAt = 0;
  kvEpochFetchedAt = 0;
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

function isKvCacheableUrl(url: URL): boolean {
  if (!url.search) return true;
  const entries = [...url.searchParams.entries()];
  if (entries.length !== 1) return false;
  const [key, val] = entries[0]!;
  return key === "page" && /^[1-9]\d{0,4}$/.test(val);
}

function buildKvPageKey(url: URL): string {
  return `${KV_PAGE_PREFIX}${url.origin}${url.pathname}${url.search}`;
}

async function syncKvEpoch(kv: KVNamespace): Promise<void> {
  const now = Date.now();
  if (now - kvEpochFetchedAt < KV_EPOCH_MEM_TTL_MS) return;
  kvEpochFetchedAt = now;
  try {
    const marker = await kv.get<Partial<EpochMarkerPayload>>(KV_EPOCH_KEY, "json");
    if (!marker) return;
    if (typeof marker.cacheEpoch === "number" && marker.cacheEpoch > isolateKnownEpoch) {
      isolateKnownEpoch = marker.cacheEpoch;
    }
    if (typeof marker.invalidatedAt === "number" && marker.invalidatedAt > isolateInvalidatedAt) {
      isolateInvalidatedAt = marker.invalidatedAt;
    }
  } catch {
    // KV epoch sync is best-effort
  }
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

export async function matchEdgePage(
  requestUrl: string,
  env?: RinEnv,
  waitUntil?: (promise: Promise<unknown>) => void,
): Promise<EdgeCacheMatchResult | null> {
  const edgeCache = getDefaultEdgeCache();
  const kv = env ? (resolveKvNamespace(env)?.binding ?? null) : null;
  if (!edgeCache && !kv) return null;

  if (kv) {
    await syncKvEpoch(kv);
  }

  const url = normalizeCacheUrl(requestUrl);
  if (edgeCache) {
    const [cached, marker] = await Promise.all([
      edgeCache.match(buildPageCacheKey(requestUrl)),
      readEpochMarker(edgeCache, url.origin),
    ]);

    if (cached) {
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
    }
  }

  if (kv && isKvCacheableUrl(url)) {
    try {
      const kvHit = await kv.get<Partial<KvCachedPage>>(buildKvPageKey(url), "json");
      if (kvHit && typeof kvHit.html === "string") {
        const pageEpoch = typeof kvHit.cacheEpoch === "number" ? kvHit.cacheEpoch : 0;
        const cachedAt = typeof kvHit.cachedAt === "number" ? kvHit.cachedAt : 0;
        if (pageEpoch >= isolateKnownEpoch && (cachedAt <= 0 || cachedAt >= isolateInvalidatedAt)) {
          const age = cachedAt > 0 ? Date.now() - cachedAt : 0;
          if (age < EDGE_STALE_MS) {
            const fresh = age < EDGE_FRESH_MS;
            const res = new Response(kvHit.html, {
              status: typeof kvHit.status === "number" ? kvHit.status : 200,
              headers: {
                "Content-Type": kvHit.contentType || "text/html; charset=utf-8",
                "X-Rin-Cache-Epoch": String(pageEpoch),
                "X-Rin-Cached-At": String(cachedAt),
                "Cache-Control": "public, max-age=600, s-maxage=600",
              },
            });
            if (edgeCache) {
              const backfill = edgeCache
                .put(buildPageCacheKey(requestUrl), res.clone())
                .catch(() => {});
              if (waitUntil) waitUntil(backfill);
              else void backfill;
            }
            return {
              response: res,
              fresh,
              cacheStatus: fresh ? "HIT-KV" : "STALE-KV",
            };
          }
        }
      }
    } catch {
      // KV L2 read is best-effort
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

export function buildServedCacheResponse(
  source: Response,
  cacheStatus: "HIT" | "MISS" | "STALE" | "HIT-KV" | "STALE-KV",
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
      if (ifNoneMatch?.split(",").some((token) => token.trim() === etag)) {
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
  env?: RinEnv,
  request?: Request,
): Response {
  const edgeCache = getDefaultEdgeCache();
  const kv = env ? (resolveKvNamespace(env)?.binding ?? null) : null;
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
  const rawUrl = new URL(requestUrl);
  const edgeClone = edgeCache ? storedResponse.clone() : null;
  const kvClone = kv && isKvCacheableUrl(rawUrl) ? storedResponse.clone() : null;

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

  if (kv && kvClone) {
    const kvTask = (async () => {
      try {
        if (cacheEpoch < isolateKnownEpoch) return;
        const html = await kvClone.text();
        if (html.length > MAX_KV_PAGE_BYTES) return;
        const payload: KvCachedPage = {
          html,
          status: storedResponse.status,
          contentType: storedResponse.headers.get("content-type") || "text/html; charset=utf-8",
          cacheEpoch,
          cachedAt: now,
        };
        await kv.put(buildKvPageKey(url), JSON.stringify(payload), { expirationTtl: 600 });
      } catch {
        // KV L2 persistence is best-effort
      }
    })();
    if (waitUntil) {
      waitUntil(kvTask);
    } else {
      void kvTask;
    }
  }

  return buildServedCacheResponse(storedResponse, "MISS", request);
}

export function invalidateEdgeEpoch(
  origin: string,
  newEpoch?: number,
  waitUntil?: (promise: Promise<unknown>) => void,
  env?: RinEnv,
): Promise<void> {
  const now = Date.now();
  isolateInvalidatedAt = Math.max(isolateInvalidatedAt, now);
  if (typeof newEpoch === "number" && Number.isFinite(newEpoch) && newEpoch > isolateKnownEpoch) {
    isolateKnownEpoch = newEpoch;
  }

  const edgeCache = getDefaultEdgeCache();
  const kv = env ? (resolveKvNamespace(env)?.binding ?? null) : null;
  if (!edgeCache && !kv) return Promise.resolve();

  const task = (async () => {
    const currentMarker = edgeCache
      ? await readEpochMarker(edgeCache, origin)
      : { cacheEpoch: 0, invalidatedAt: 0 };
    const nextEpoch = Math.max(
      isolateKnownEpoch,
      currentMarker.cacheEpoch,
      typeof newEpoch === "number" ? newEpoch : 0,
    );
    isolateKnownEpoch = nextEpoch;
    kvEpochFetchedAt = Date.now();

    const epochPayload: EpochMarkerPayload = {
      cacheEpoch: nextEpoch,
      invalidatedAt: isolateInvalidatedAt,
    };
    const ops: Array<Promise<unknown>> = [];

    if (edgeCache) {
      ops.push(
        edgeCache.put(
          buildEpochMarkerKey(origin),
          new Response(JSON.stringify(epochPayload), {
            headers: {
              "Content-Type": "application/json",
              "Cache-Control": "public, max-age=600, s-maxage=600",
            },
          }),
        ),
      );
    }

    if (kv) {
      ops.push(kv.put(KV_EPOCH_KEY, JSON.stringify(epochPayload)));
    }

    await Promise.allSettled(ops);
  })();

  if (waitUntil) {
    waitUntil(task);
  }
  return task;
}
