import {
  buildR2CacheControl,
  DEFAULT_R2_CACHE_CONFIG,
  type PublicSiteConfig,
  type R2CacheConfig,
} from "@openrin/contracts";
import type { RinEnv } from "@openrin/server";
import { FEED_OR_META_PATH_RE, publicPathToR2Key } from "./paths.ts";
import { putR2WithRetry } from "./r2-retry.ts";
import { readMirrorR2CacheConfig, resolveMirrorDb } from "./storage.ts";
import { CONCURRENCY } from "./types.ts";

const HTML_NO_CACHE_DEFAULT = "no-cache, max-age=0, must-revalidate";

function resolveHtmlCacheControl(rule: R2CacheConfig["html"]): string {
  const raw = buildR2CacheControl(rule, HTML_NO_CACHE_DEFAULT);
  if (rule.policy === "no-cache" && raw === "no-cache") {
    return HTML_NO_CACHE_DEFAULT;
  }
  if (rule.policy === "revalidate") {
    const parts = raw
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);
    const missing: string[] = [];
    if (!parts.some((part) => /^max-age=0$/i.test(part))) missing.push("max-age=0");
    if (!parts.some((part) => /^must-revalidate$/i.test(part))) missing.push("must-revalidate");
    if (missing.length > 0) {
      const noCacheIdx = parts.findIndex((part) => /^no-cache$/i.test(part));
      const maxAge0Idx = parts.findIndex((part) => /^max-age=0$/i.test(part));
      const insertAt =
        missing.length === 1 && missing[0] === "must-revalidate" && maxAge0Idx >= 0
          ? maxAge0Idx + 1
          : noCacheIdx >= 0
            ? noCacheIdx + 1
            : parts.length;
      parts.splice(insertAt, 0, ...missing);
      return parts.join(", ");
    }
  }
  return raw;
}

export async function runBounded<T>(
  items: readonly T[],
  fn: (item: T) => Promise<void>,
): Promise<void> {
  let idx = 0;
  const workers = Array.from({ length: Math.min(CONCURRENCY, items.length) }, async () => {
    while (idx < items.length) {
      const item = items[idx++]!;
      await fn(item);
    }
  });
  await Promise.all(workers);
}

export async function renderPathToR2(
  bucket: R2Bucket,
  env: RinEnv,
  origin: string,
  pathname: string,
  d1Bookmark?: string,
  r2Cache?: R2CacheConfig,
  preloadedSite?: PublicSiteConfig,
): Promise<string | null> {
  const req = new Request(`${origin.replace(/\/+$/, "")}${pathname}`, {
    method: "GET",
    headers: d1Bookmark ? { Cookie: `rin_d1_bm=${d1Bookmark}` } : undefined,
  });
  const isMeta = FEED_OR_META_PATH_RE.test(pathname);
  const siteOpts = preloadedSite ? { preloadedSite } : undefined;
  const webHost = await import("@openrin/web-host");
  const res = isMeta
    ? await webHost.handleMetaRequest(req, env, undefined, siteOpts)
    : await webHost.handleSsrRequest(req, env, undefined, siteOpts);
  if (res.status !== 200) {
    await res.body?.cancel().catch(() => {});
    return null;
  }
  const key = publicPathToR2Key(pathname);
  const bytes = new Uint8Array(await res.arrayBuffer());
  const contentType =
    res.headers.get("content-type") ||
    (pathname === "/robots.txt" ? "text/plain; charset=utf-8" : "text/html; charset=utf-8");
  const cfg = r2Cache ?? DEFAULT_R2_CACHE_CONFIG;
  const cacheControl =
    pathname === "/robots.txt"
      ? "public, max-age=86400"
      : isMeta
        ? buildR2CacheControl(cfg.feeds, "public, max-age=300, s-maxage=600")
        : resolveHtmlCacheControl(cfg.html);
  await putR2WithRetry(bucket, key, bytes, { httpMetadata: { contentType, cacheControl } });
  return key;
}

export async function renderBatchToR2(
  bucket: R2Bucket,
  env: RinEnv,
  origin: string,
  paths: readonly string[],
  d1Bookmark?: string,
  r2Cache?: R2CacheConfig,
): Promise<string[]> {
  if (paths.length === 0) return [];
  const db = resolveMirrorDb(env.DB, d1Bookmark);
  const { fetchSiteContextWithConfig } = await import("@openrin/web-host");
  const [resolvedCache, preloadedSite] = await Promise.all([
    r2Cache ? Promise.resolve(r2Cache) : readMirrorR2CacheConfig(db),
    fetchSiteContextWithConfig(db).catch(() => undefined),
  ]);
  const results: Array<string | null> = new Array(paths.length).fill(null);
  let idx = 0;
  const workers = Array.from({ length: Math.min(CONCURRENCY, paths.length) }, async () => {
    while (idx < paths.length) {
      const current = idx++;
      results[current] = await renderPathToR2(
        bucket,
        env,
        origin,
        paths[current]!,
        d1Bookmark,
        resolvedCache,
        preloadedSite,
      );
    }
  });
  await Promise.all(workers);
  return results.filter((k): k is string => Boolean(k));
}
