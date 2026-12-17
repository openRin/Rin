import { buildR2CacheControl, normalizeR2CacheConfig } from "@openrin/contracts";
import { getReadSession, SETTING_KEYS } from "@openrin/core";
import type { ServerEnv } from "../env.ts";
import { isGenericBinaryMime, sniffBlobBodyMime, sniffImageMimeFromBytes } from "../image-mime.ts";
import { getIsolateCache, invalidateIsolateCache } from "../isolate-cache.ts";
import type { StoredStorageConfig } from "../settings-store.ts";
import {
  buildSafeBlobHeaders,
  DEFAULT_MEDIA_CACHE_CONTROL,
  fetchS3Object,
  resolveR2Bucket,
} from "../storage.ts";
import { safeJsonParse } from "../utils.ts";

const META_SETTING_TTL_MS = 30_000;
export const FAVICON_CACHE_CONTROL = "public, max-age=3600, stale-while-revalidate=86400";

export function invalidateMetaSettingCaches(d1?: D1Database): void {
  if (d1) {
    delete getIsolateCache(d1).metaSettings;
    return;
  }
  invalidateIsolateCache();
}

async function readCachedS3Config(d1: D1Database): Promise<StoredStorageConfig | null> {
  const now = Date.now();
  const bucket = getIsolateCache(d1);
  const entry = bucket.metaSettings;
  if (entry?.s3 && entry.s3.expiresAt > now) {
    return entry.s3.value;
  }
  try {
    const row = await getReadSession(d1)
      .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
      .bind(SETTING_KEYS.STORAGE_S3)
      .first<{ value_json?: string }>();
    const value = row?.value_json
      ? safeJsonParse<StoredStorageConfig | null>(row.value_json, null)
      : null;
    bucket.metaSettings = { ...entry, s3: { value, expiresAt: now + META_SETTING_TTL_MS } };
    return value;
  } catch {
    return null;
  }
}

export async function readCachedFaviconAndOptionalS3(
  d1: D1Database,
  needS3: boolean,
): Promise<{ favicon: string; s3?: StoredStorageConfig | null }> {
  const now = Date.now();
  const bucket = getIsolateCache(d1);
  const entry = bucket.metaSettings;
  const favFresh = entry?.favicon && entry.favicon.expiresAt > now;
  const s3Fresh = !needS3 || (entry?.s3 && entry.s3.expiresAt > now);
  if (favFresh && s3Fresh) {
    return { favicon: entry!.favicon!.value, s3: entry?.s3?.value };
  }

  try {
    const keys = needS3
      ? [SETTING_KEYS.SITE_FAVICON, SETTING_KEYS.STORAGE_S3]
      : [SETTING_KEYS.SITE_FAVICON];
    const res = await getReadSession(d1)
      .prepare(
        `SELECT key, value_json FROM site_settings WHERE key IN (${keys.map(() => "?").join(", ")})`,
      )
      .bind(...keys)
      .all<{ key: string; value_json: string }>();
    const map = new Map((res.results ?? []).map((r) => [r.key, r.value_json]));
    const rawFav = map.get(SETTING_KEYS.SITE_FAVICON);
    const parsedFav = rawFav ? safeJsonParse<unknown>(rawFav, "") : "";
    const favicon = typeof parsedFav === "string" ? parsedFav.trim() : "";

    const nextEntry = {
      ...entry,
      favicon: { value: favicon, expiresAt: now + META_SETTING_TTL_MS },
      ...(needS3
        ? {
            s3: {
              value: map.get(SETTING_KEYS.STORAGE_S3)
                ? safeJsonParse<StoredStorageConfig | null>(map.get(SETTING_KEYS.STORAGE_S3), null)
                : null,
              expiresAt: now + META_SETTING_TTL_MS,
            },
          }
        : {}),
    };
    bucket.metaSettings = nextEntry;
    return { favicon, s3: nextEntry.s3?.value };
  } catch {
    return { favicon: "", s3: null };
  }
}

export async function readCachedSiteFavicon(d1: D1Database): Promise<string> {
  const { favicon } = await readCachedFaviconAndOptionalS3(d1, false);
  return favicon;
}

export async function readCachedMediaCacheControl(d1: D1Database): Promise<string> {
  const now = Date.now();
  const bucket = getIsolateCache(d1);
  const entry = bucket.metaSettings;
  if (entry?.mediaCacheControl && entry.mediaCacheControl.expiresAt > now) {
    return entry.mediaCacheControl.value;
  }
  try {
    const row = await getReadSession(d1)
      .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
      .bind(SETTING_KEYS.R2_CACHE_CONFIG)
      .first<{ value_json?: string }>();
    const raw = row?.value_json ? safeJsonParse<unknown>(row.value_json, null) : null;
    const value = buildR2CacheControl(
      normalizeR2CacheConfig(raw).media,
      DEFAULT_MEDIA_CACHE_CONTROL,
    );
    bucket.metaSettings = {
      ...entry,
      mediaCacheControl: { value, expiresAt: now + META_SETTING_TTL_MS },
    };
    return value;
  } catch {
    return DEFAULT_MEDIA_CACHE_CONTROL;
  }
}

export function decodeBlobKey(rawPath: string): string | null {
  const raw = rawPath.replace(/^\/blob\//, "");
  if (!raw) return null;
  try {
    const decoded = raw
      .split("/")
      .filter((seg) => seg.length > 0)
      .map((seg) => decodeURIComponent(seg));
    if (decoded.length === 0 || decoded.some((seg) => seg === "." || seg === "..")) {
      return null;
    }
    return decoded.join("/");
  } catch {
    return null;
  }
}

export async function serveBlobKey(
  key: string,
  method: "GET" | "HEAD",
  env: ServerEnv["Bindings"],
  cacheControl?: string,
  preloadedS3?: StoredStorageConfig | null,
): Promise<Response | null> {
  const applyHeaders = (sourceHeaders: Headers) => {
    const headers = buildSafeBlobHeaders(sourceHeaders);
    if (cacheControl) {
      headers.set("Cache-Control", cacheControl);
    }
    return headers;
  };

  const r2 = resolveR2Bucket(env);
  if (r2) {
    if (method === "HEAD") {
      const headObj = await r2.bucket.head(key);
      if (!headObj) return null;
      const sourceHeaders = new Headers();
      if (typeof headObj.writeHttpMetadata === "function") {
        headObj.writeHttpMetadata(sourceHeaders);
      }
      if (headObj.httpEtag) sourceHeaders.set("ETag", headObj.httpEtag);
      sourceHeaders.set("Content-Length", String(headObj.size));
      if (isGenericBinaryMime(sourceHeaders.get("content-type"))) {
        try {
          const rangeObj = await r2.bucket.get(key, { range: { offset: 0, length: 16 } });
          if (rangeObj) {
            const headBytes = new Uint8Array(await rangeObj.arrayBuffer()).subarray(0, 16);
            const detected = sniffImageMimeFromBytes(headBytes);
            if (detected) {
              sourceHeaders.set("Content-Type", detected.mimeType);
            }
          }
        } catch {
          // Keep existing metadata if range read is unsupported
        }
      }
      return new Response(null, { status: 200, headers: applyHeaders(sourceHeaders) });
    }
    const obj = await r2.bucket.get(key);
    if (!obj) return null;
    const sourceHeaders = new Headers();
    if (typeof obj.writeHttpMetadata === "function") {
      obj.writeHttpMetadata(sourceHeaders);
    } else if (obj.httpMetadata?.contentType) {
      sourceHeaders.set("Content-Type", obj.httpMetadata.contentType);
    }
    if (obj.httpEtag) sourceHeaders.set("ETag", obj.httpEtag);
    if (typeof obj.size === "number") sourceHeaders.set("Content-Length", String(obj.size));
    let responseBody: ReadableStream<Uint8Array> | Uint8Array | null = obj.body;
    if (isGenericBinaryMime(sourceHeaders.get("content-type"))) {
      const sniffed = await sniffBlobBodyMime(obj.body);
      responseBody = sniffed.body;
      if (sniffed.detected) {
        sourceHeaders.set("Content-Type", sniffed.detected.mimeType);
      }
    }
    return new Response(responseBody as BodyInit | null, {
      status: 200,
      headers: applyHeaders(sourceHeaders),
    });
  }

  const s3Cfg = preloadedS3 !== undefined ? preloadedS3 : await readCachedS3Config(env.DB);
  if (!s3Cfg?.s3Endpoint || !s3Cfg.s3Bucket || !s3Cfg.s3AccessKeyId || !s3Cfg.s3SecretAccessKey) {
    return null;
  }

  const res = await fetchS3Object(s3Cfg, key, method);
  if (!res) {
    return null;
  }

  if (method === "GET" && isGenericBinaryMime(res.headers.get("content-type"))) {
    const sourceHeaders = new Headers(res.headers);
    const sniffed = await sniffBlobBodyMime(res.body);
    if (sniffed.detected) {
      sourceHeaders.set("Content-Type", sniffed.detected.mimeType);
    }
    return new Response(sniffed.body as BodyInit | null, {
      status: 200,
      headers: applyHeaders(sourceHeaders),
    });
  }

  return new Response(method === "HEAD" ? null : res.body, {
    status: 200,
    headers: applyHeaders(res.headers),
  });
}
