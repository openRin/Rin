import {
  buildR2CacheControl,
  DEFAULT_R2_CACHE_CONFIG,
  type PublicSiteConfig,
  type R2CacheConfig,
} from "@openrin/contracts";
import type { RinEnv } from "@openrin/server";
import type { PageInputDepsEntry } from "@openrin/server/input-provenance";
import { FEED_OR_META_PATH_RE, publicPathToR2Key } from "./paths.ts";
import { putR2WithRetry } from "./r2-retry.ts";
import { readMirrorR2CacheConfig, resolveMirrorDb } from "./storage.ts";
import { CONCURRENCY } from "./types.ts";

const HTML_NO_CACHE_DEFAULT = "no-cache, max-age=0, must-revalidate";
const HASH_TEXT_ENCODER = new TextEncoder();

export interface RenderPathResult {
  status: "written" | "unchanged" | "failed";
  key: string;
  pathname: string;
  deps: string[];
  hash?: string;
  httpStatus?: number;
  error?: string;
}

export interface RenderBatchResult {
  writtenKeys: string[];
  unchangedKeys: string[];
  failedKeys: string[];
  hashes: Record<string, string>;
  depEntries: PageInputDepsEntry[];
}

export async function computeMirrorContentHash(
  contentType: string,
  cacheControl: string,
  bytes: Uint8Array,
): Promise<string> {
  const header = HASH_TEXT_ENCODER.encode(`${contentType}\0${cacheControl}\0`);
  const combined = new Uint8Array(header.byteLength + bytes.byteLength);
  combined.set(header, 0);
  combined.set(bytes, header.byteLength);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", combined));
  let hex = "";
  for (let i = 0; i < 8; i += 1) {
    hex += digest[i]!.toString(16).padStart(2, "0");
  }
  return hex;
}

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

export async function renderPathToR2Detailed(
  bucket: R2Bucket,
  env: RinEnv,
  origin: string,
  pathname: string,
  d1Bookmark?: string,
  r2Cache?: R2CacheConfig,
  preloadedSite?: PublicSiteConfig,
  prevHash?: string,
): Promise<RenderPathResult> {
  const key = publicPathToR2Key(pathname);
  const req = new Request(`${origin.replace(/\/+$/, "")}${pathname}`, {
    method: "GET",
    headers: d1Bookmark ? { Cookie: `rin_d1_bm=${d1Bookmark}` } : undefined,
  });
  const isMeta = FEED_OR_META_PATH_RE.test(pathname);
  const deps = new Set<string>();
  const siteOpts = preloadedSite ? { preloadedSite, traceDeps: deps } : { traceDeps: deps };
  let res: Response;
  try {
    const webHost = await import("@openrin/web-host");
    res = isMeta
      ? await webHost.handleMetaRequest(req, env, undefined, siteOpts)
      : await webHost.handleSsrRequest(req, env, undefined, siteOpts);
  } catch (err) {
    return {
      status: "failed",
      key,
      pathname,
      deps: [...deps],
      error: err instanceof Error ? err.message : String(err),
    };
  }
  if (res.status !== 200) {
    await res.body?.cancel().catch(() => {});
    return {
      status: "failed",
      key,
      pathname,
      deps: [...deps],
      httpStatus: res.status,
      error: `HTTP ${res.status} for ${pathname}`,
    };
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  const contentType =
    res.headers.get("content-type") ||
    (pathname === "/robots.txt"
      ? "text/plain; charset=utf-8"
      : pathname === "/sitemap.xsl"
        ? "application/xslt+xml; charset=utf-8"
        : "text/html; charset=utf-8");
  const cfg = r2Cache ?? DEFAULT_R2_CACHE_CONFIG;
  const cacheControl =
    pathname === "/robots.txt" || pathname === "/sitemap.xsl"
      ? "public, max-age=86400"
      : isMeta
        ? buildR2CacheControl(cfg.feeds, "public, max-age=300, s-maxage=600")
        : resolveHtmlCacheControl(cfg.html);
  const hash = await computeMirrorContentHash(contentType, cacheControl, bytes);
  if (prevHash && prevHash === hash) {
    return { status: "unchanged", key, pathname, deps: [...deps], hash };
  }
  await putR2WithRetry(bucket, key, bytes, { httpMetadata: { contentType, cacheControl } });
  return { status: "written", key, pathname, deps: [...deps], hash };
}

export async function renderPathToR2(
  bucket: R2Bucket,
  env: RinEnv,
  origin: string,
  pathname: string,
  d1Bookmark?: string,
  r2Cache?: R2CacheConfig,
  preloadedSite?: PublicSiteConfig,
  prevHash?: string,
): Promise<string | null> {
  const result = await renderPathToR2Detailed(
    bucket,
    env,
    origin,
    pathname,
    d1Bookmark,
    r2Cache,
    preloadedSite,
    prevHash,
  );
  return result.status === "failed" ? null : result.key;
}

export async function renderBatchToR2Detailed(
  bucket: R2Bucket,
  env: RinEnv,
  origin: string,
  paths: readonly string[],
  d1Bookmark?: string,
  r2Cache?: R2CacheConfig,
  prevHashes?: Readonly<Record<string, string>>,
  onProgress?: (completed: number, total: number) => void | Promise<void>,
): Promise<RenderBatchResult> {
  if (paths.length === 0) {
    return { writtenKeys: [], unchangedKeys: [], failedKeys: [], hashes: {}, depEntries: [] };
  }
  const db = resolveMirrorDb(env.DB, d1Bookmark);
  const { fetchSiteContextWithConfig } = await import("@openrin/web-host");
  const [resolvedCache, preloadedSite] = await Promise.all([
    r2Cache ? Promise.resolve(r2Cache) : readMirrorR2CacheConfig(db),
    fetchSiteContextWithConfig(db).catch(() => undefined),
  ]);
  const results: Array<RenderPathResult | null> = new Array(paths.length).fill(null);
  let idx = 0;
  let done = 0;
  const workers = Array.from({ length: Math.min(CONCURRENCY, paths.length) }, async () => {
    while (idx < paths.length) {
      const current = idx++;
      const pathname = paths[current]!;
      const key = publicPathToR2Key(pathname);
      results[current] = await renderPathToR2Detailed(
        bucket,
        env,
        origin,
        pathname,
        d1Bookmark,
        resolvedCache,
        preloadedSite,
        prevHashes?.[key],
      );
      done += 1;
      if (onProgress) {
        await Promise.resolve(onProgress(done, paths.length)).catch(() => {});
      }
    }
  });
  await Promise.all(workers);
  const writtenKeys: string[] = [];
  const unchangedKeys: string[] = [];
  const failedKeys: string[] = [];
  const hashes: Record<string, string> = {};
  const depEntries: PageInputDepsEntry[] = [];
  for (const res of results) {
    if (!res) continue;
    if (res.status === "written") {
      writtenKeys.push(res.key);
      if (res.hash) hashes[res.key] = res.hash;
      if (res.deps.length > 0) depEntries.push({ path: res.pathname, tags: res.deps });
    } else if (res.status === "unchanged") {
      unchangedKeys.push(res.key);
      if (res.hash) hashes[res.key] = res.hash;
      if (res.deps.length > 0) depEntries.push({ path: res.pathname, tags: res.deps });
    } else {
      failedKeys.push(res.key);
    }
  }
  return { writtenKeys, unchangedKeys, failedKeys, hashes, depEntries };
}

export async function renderBatchToR2(
  bucket: R2Bucket,
  env: RinEnv,
  origin: string,
  paths: readonly string[],
  d1Bookmark?: string,
  r2Cache?: R2CacheConfig,
  prevHashes?: Readonly<Record<string, string>>,
): Promise<string[]> {
  const result = await renderBatchToR2Detailed(
    bucket,
    env,
    origin,
    paths,
    d1Bookmark,
    r2Cache,
    prevHashes,
  );
  return [...result.writtenKeys, ...result.unchangedKeys];
}
