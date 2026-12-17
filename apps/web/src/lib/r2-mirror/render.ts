import {
  buildR2CacheControl,
  DEFAULT_R2_CACHE_CONFIG,
  type R2CacheConfig,
} from "@openrin/contracts";
import type { RinEnv } from "@openrin/server";
import { handleMetaRequest } from "../../handlers/meta.ts";
import { handleSsrRequest } from "../../ssr/render-page.tsx";
import { FEED_OR_META_PATH_RE, publicPathToR2Key } from "./paths.ts";
import { readMirrorR2CacheConfig, resolveMirrorDb } from "./storage.ts";
import { CONCURRENCY } from "./types.ts";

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
): Promise<string | null> {
  const req = new Request(`${origin.replace(/\/+$/, "")}${pathname}`, {
    method: "GET",
    headers: d1Bookmark ? { Cookie: `rin_d1_bm=${d1Bookmark}` } : undefined,
  });
  const isMeta = FEED_OR_META_PATH_RE.test(pathname);
  const res = isMeta ? await handleMetaRequest(req, env) : await handleSsrRequest(req, env);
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
        : buildR2CacheControl(cfg.html, "no-cache");
  await bucket.put(key, bytes, { httpMetadata: { contentType, cacheControl } });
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
  const resolvedCache =
    r2Cache ?? (await readMirrorR2CacheConfig(resolveMirrorDb(env.DB, d1Bookmark)));
  const keys = await Promise.all(
    paths.map((p) => renderPathToR2(bucket, env, origin, p, d1Bookmark, resolvedCache)),
  );
  return keys.filter((k): k is string => Boolean(k));
}
