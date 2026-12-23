import {
  buildR2CacheControl,
  DEFAULT_R2_CACHE_CONFIG,
  type PublicSiteConfig,
  type R2CacheConfig,
} from "@openrin/contracts";
import type { RinEnv } from "@openrin/server";
import type { PageInputDepsEntry } from "@openrin/server/input-provenance";
import { fetchSiteContextWithConfig, handleMetaRequest, handleSsrRequest } from "@openrin/web-host";
import { FEED_OR_META_PATH_RE, publicPathToR2Key } from "./paths.ts";
import { putR2WithRetry } from "./r2-retry.ts";
import { resolveMirrorDb } from "./storage.ts";
import { isMirrorTaskSuperseded } from "./task-job-sync.ts";
import { CONCURRENCY, type MirrorChunkReceipt } from "./types.ts";

interface RenderFence {
  taskJobId?: string;
  taskGeneration?: number;
}

export interface RenderPathResult {
  status: "written" | "unchanged" | "gone" | "failed";
  key: string;
  pathname: string;
  deps?: string[];
  hash?: string;
  httpStatus?: number;
}

export interface RenderBatchResult {
  writtenKeys: string[];
  unchangedKeys: string[];
  goneKeys: string[];
  failedKeys: string[];
  hashes: Record<string, string>;
  depEntries: PageInputDepsEntry[];
}

// Older batch producers omit goneKeys when they have no deletions to report.
type CompatibleBatchResult = Omit<RenderBatchResult, "goneKeys"> &
  Pick<MirrorChunkReceipt, "goneKeys">;

export function emptyRenderBatch(): RenderBatchResult {
  return {
    writtenKeys: [],
    unchangedKeys: [],
    goneKeys: [],
    failedKeys: [],
    hashes: {},
    depEntries: [],
  };
}

const TEXT_ENCODER = new TextEncoder();

export async function computeMirrorContentHash(
  contentType: string,
  cacheControl: string,
  bytes: Uint8Array,
) {
  const header = TEXT_ENCODER.encode(`${contentType}\n${cacheControl}\n`);
  const input = new Uint8Array(header.length + bytes.length);
  input.set(header);
  input.set(bytes, header.length);
  const digest = await crypto.subtle.digest("SHA-256", input);
  return Array.from(new Uint8Array(digest, 0, 8), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function resolveHtmlCacheControl(config: R2CacheConfig) {
  return buildR2CacheControl(config.html, "no-cache, max-age=0, must-revalidate");
}

export async function runBounded<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
) {
  const results = new Array<R>(items.length);
  let cursor = 0;
  async function worker() {
    while (cursor < items.length) {
      const i = cursor++;
      results[i] = await fn(items[i]!, i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(items.length, limit) }, worker));
  return results;
}

export async function renderPathToR2Detailed(
  bucket: R2Bucket,
  env: RinEnv,
  origin: string,
  pathname: string,
  d1Bookmark?: string,
  cache = DEFAULT_R2_CACHE_CONFIG,
  preloadedSite?: PublicSiteConfig,
  prevHash?: string,
  fence?: RenderFence,
): Promise<RenderPathResult> {
  const key = publicPathToR2Key(pathname);
  try {
    const traceDeps = new Set<string>();
    const request = new Request(new URL(pathname, origin));
    const meta = FEED_OR_META_PATH_RE.test(pathname);
    const handle = meta ? handleMetaRequest : handleSsrRequest;
    const response = await handle(
      request,
      d1Bookmark ? { ...env, DB: resolveMirrorDb(env, d1Bookmark) } : env,
      undefined,
      { preloadedSite, traceDeps },
    );
    if (!response) return { key, pathname, status: "failed" };
    if (response.status !== 200) {
      const httpStatus = response.status;
      await response.body?.cancel();
      return {
        key,
        pathname,
        httpStatus,
        status: httpStatus === 404 || httpStatus === 410 ? "gone" : "failed",
      };
    }
    const contentType =
      pathname === "/sitemap.xsl"
        ? "application/xslt+xml; charset=utf-8"
        : (response.headers.get("content-type") ?? "text/html; charset=utf-8");
    const cacheControl =
      pathname === "/robots.txt" || pathname === "/sitemap.xsl"
        ? "public, max-age=86400"
        : meta
          ? buildR2CacheControl(cache.feeds, "public, max-age=300, s-maxage=600")
          : resolveHtmlCacheControl(cache);
    const bytes = new Uint8Array(await response.arrayBuffer());
    const hash = await computeMirrorContentHash(contentType, cacheControl, bytes);
    const result = { key, pathname, deps: [...traceDeps], hash };
    // A cancelled publisher may have replaced the bytes without committing its manifest.
    const fenced = Boolean(fence?.taskJobId && env.DB);
    let current: R2Object | null = null;
    if (fenced && hash !== prevHash) {
      const [head, superseded] = await Promise.all([
        bucket.head(key),
        isMirrorTaskSuperseded(env.DB, fence!.taskJobId, fence!.taskGeneration),
      ]);
      if (superseded) return { key, pathname, status: "failed" };
      current = head;
    } else if (fenced || hash === prevHash) {
      current = await bucket.head(key);
      if (hash === prevHash && current?.customMetadata?.mirrorHash === hash)
        return { ...result, status: "unchanged" };
      if (
        fenced &&
        (await isMirrorTaskSuperseded(env.DB, fence!.taskJobId, fence!.taskGeneration))
      ) {
        return { key, pathname, status: "failed" };
      }
    }
    let onlyIf: R2Conditional | undefined;
    if (fenced) {
      onlyIf = current?.etag
        ? { etagMatches: current.etag }
        : current
          ? undefined
          : { etagDoesNotMatch: "*" };
    }
    const stored = await putR2WithRetry(bucket, key, bytes, {
      customMetadata: { mirrorHash: hash },
      httpMetadata: { contentType, cacheControl },
      ...(onlyIf ? { onlyIf } : {}),
    });
    if (onlyIf && stored === null) return { key, pathname, status: "failed" };
    return { ...result, status: "written" };
  } catch (err) {
    console.warn("[mirror] Failed to render", pathname, err);
    return { key, pathname, status: "failed" };
  }
}

export async function renderPathToR2(...args: Parameters<typeof renderPathToR2Detailed>) {
  const result = await renderPathToR2Detailed(...args);
  return result.status === "written" || result.status === "unchanged" ? result.key : null;
}

export async function renderBatchToR2Detailed(
  bucket: R2Bucket,
  env: RinEnv,
  origin: string,
  paths: readonly string[],
  d1Bookmark?: string,
  cache = DEFAULT_R2_CACHE_CONFIG,
  preloadedSite?: PublicSiteConfig,
  prevHashes?: Record<string, string>,
  fence?: RenderFence,
): Promise<CompatibleBatchResult> {
  const renderEnv = d1Bookmark ? { ...env, DB: resolveMirrorDb(env, d1Bookmark) } : env;
  const site = preloadedSite ?? (await fetchSiteContextWithConfig(renderEnv.DB));
  const results = await runBounded(paths, CONCURRENCY, (path) =>
    renderPathToR2Detailed(
      bucket,
      renderEnv,
      origin,
      path,
      undefined,
      cache,
      site,
      prevHashes?.[publicPathToR2Key(path)],
      fence,
    ),
  );
  const batch = emptyRenderBatch();
  for (const { status, key, pathname, hash, deps } of results) {
    batch[`${status}Keys`].push(key);
    if (hash) batch.hashes[key] = hash;
    if (deps) batch.depEntries.push({ path: pathname, tags: deps });
  }
  return batch;
}

export async function renderBatchToR2(...args: Parameters<typeof renderBatchToR2Detailed>) {
  return (await renderBatchToR2Detailed(...args)).writtenKeys;
}
