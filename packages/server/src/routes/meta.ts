import {
  buildR2CacheControl,
  buildVariantStorageKey,
  getFallbackPresetsForWidth,
  type I18nSettings,
  normalizeR2CacheConfig,
  type SupportedLocale,
} from "@openrin/contracts";
import {
  createPublicCacheHeaders,
  DEFAULT_I18N_SETTINGS,
  getReadSession,
  PUBLIC_ENTRY_LISTED_SQL,
  SETTING_KEYS,
} from "@openrin/core";
import { buildLocalizedPath } from "@openrin/i18n/routing";
import { resolveImagesBinding } from "../cf-bindings.ts";
import type { ServerEnv } from "../env.ts";
import { isGenericBinaryMime, sniffBlobBodyMime, sniffImageMimeFromBytes } from "../image-mime.ts";
import { maybeTransformImageResponse } from "../image-transform.ts";
import { getIsolateCache, invalidateIsolateCache } from "../isolate-cache.ts";
import { Router } from "../router.ts";
import type { StoredStorageConfig } from "../settings-store.ts";
import {
  buildSafeBlobHeaders,
  DEFAULT_MEDIA_CACHE_CONTROL,
  fetchS3Object,
  resolveR2Bucket,
} from "../storage.ts";
import { serverTimingMiddleware } from "../timing.ts";
import { escapeXml, safeJsonParse } from "../utils.ts";
import { registerFeedRoutes } from "./feeds.ts";

const META_SETTING_TTL_MS = 30_000;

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

async function readCachedFaviconAndOptionalS3(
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

async function readCachedMediaCacheControl(d1: D1Database): Promise<string> {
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

function decodeBlobKey(rawPath: string): string | null {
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

export function createPublicMetaApp() {
  const app = new Router<ServerEnv>();
  app.use("*", serverTimingMiddleware);

  registerFeedRoutes(app);

  const FAVICON_CACHE_CONTROL = "public, max-age=3600, stale-while-revalidate=86400";

  async function serveBlobKey(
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

  async function serveDynamicFavicon(c: {
    req: { path: string; method: string; url: string };
    env: ServerEnv["Bindings"];
    text: (t: string, s: 400 | 404 | 500) => Response;
  }): Promise<Response> {
    const method = c.req.method === "HEAD" ? "HEAD" : "GET";
    const needS3 = !resolveR2Bucket(c.env);
    const { favicon: siteFavicon, s3 } = await readCachedFaviconAndOptionalS3(c.env.DB, needS3);

    if (siteFavicon.startsWith("/blob/")) {
      const key = decodeBlobKey(siteFavicon);
      if (key) {
        try {
          const blobRes = await serveBlobKey(key, method, c.env, FAVICON_CACHE_CONTROL, s3);
          if (blobRes) return blobRes;
        } catch {
          // Degrade gracefully on transient storage failures
        }
      }
    } else if (/^https?:\/\//i.test(siteFavicon)) {
      return new Response(null, {
        status: 302,
        headers: {
          Location: siteFavicon,
          "Cache-Control": FAVICON_CACHE_CONTROL,
        },
      });
    }

    return new Response(method === "HEAD" ? null : "Not Found", {
      status: 404,
      headers: {
        "Cache-Control": "no-cache",
      },
    });
  }

  for (const faviconPath of ["/favicon.ico", "/favicon.png", "/apple-touch-icon.png"] as const) {
    app.get(faviconPath, serveDynamicFavicon);
  }

  app.get("/robots.txt", (c) => {
    const origin = new URL(c.req.url).origin;
    const lines = [
      "User-agent: *",
      "Allow: /",
      "Disallow: /admin/",
      "Disallow: /api/",
      `Sitemap: ${origin}/sitemap.xml`,
    ];
    return c.text(lines.join("\n"), 200, {
      "Cache-Control": "public, max-age=86400",
    });
  });

  app.get("/sitemap.xml", async (c) => {
    const origin = new URL(c.req.url).origin;
    const session = getReadSession(c.env.DB);
    const [settingsRes, postsRes, pagesRes] = await session.batch([
      session
        .prepare("SELECT key, value_json FROM site_settings WHERE key IN (?, ?)")
        .bind(SETTING_KEYS.I18N_CONFIG, SETTING_KEYS.CACHE_EPOCH),
      session.prepare(
        "SELECT e.id, e.slug, e.type, e.updated_at, " +
          "(SELECT GROUP_CONCAT(t.locale) FROM (SELECT locale FROM entry_translations WHERE entry_id = e.id ORDER BY sort_order ASC, id ASC) t) AS locales_csv " +
          `FROM entries e WHERE e.type = 'post' AND ${PUBLIC_ENTRY_LISTED_SQL} ` +
          "ORDER BY e.pinned DESC, e.published_at DESC, e.id DESC LIMIT 500",
      ),
      session.prepare(
        "SELECT e.id, e.slug, e.type, e.updated_at, " +
          "(SELECT GROUP_CONCAT(t.locale) FROM (SELECT locale FROM entry_translations WHERE entry_id = e.id ORDER BY sort_order ASC, id ASC) t) AS locales_csv " +
          `FROM entries e WHERE e.type = 'page' AND ${PUBLIC_ENTRY_LISTED_SQL} ` +
          "ORDER BY e.pinned DESC, e.published_at DESC, e.id DESC LIMIT 200",
      ),
    ]);

    const settingsMap = new Map(
      ((settingsRes?.results ?? []) as Array<{ key: string; value_json: string }>).map((r) => [
        r.key,
        r.value_json,
      ]),
    );
    const rawI18n = settingsMap.get(SETTING_KEYS.I18N_CONFIG);
    const i18n = safeJsonParse<I18nSettings>(rawI18n, DEFAULT_I18N_SETTINGS);
    const rawEpoch = safeJsonParse<number>(settingsMap.get(SETTING_KEYS.CACHE_EPOCH), 1);
    const cacheEpoch = Number.isFinite(rawEpoch) && rawEpoch > 0 ? rawEpoch : 1;
    const defaultLocale = i18n.defaultLocale || DEFAULT_I18N_SETTINGS.defaultLocale;
    const enabledLocales =
      Array.isArray(i18n.enabledLocales) && i18n.enabledLocales.length > 0
        ? i18n.enabledLocales
        : DEFAULT_I18N_SETTINGS.enabledLocales;

    interface SitemapUrlNode {
      loc: string;
      lastmod?: string;
      alternates: Array<{ hreflang: string; href: string }>;
    }

    const urlNodes: SitemapUrlNode[] = [];
    const homeAlternates = enabledLocales.map((loc) => ({
      hreflang: loc,
      href: `${origin}${buildLocalizedPath("/", loc, defaultLocale)}`,
    }));
    for (const alt of homeAlternates) {
      urlNodes.push({ loc: alt.href, alternates: homeAlternates });
    }

    const rows = [
      ...((postsRes?.results ?? []) as Array<{
        id: number;
        slug: string;
        type: string;
        updated_at: string;
        locales_csv: string | null;
      }>),
      ...((pagesRes?.results ?? []) as Array<{
        id: number;
        slug: string;
        type: string;
        updated_at: string;
        locales_csv: string | null;
      }>),
    ];

    const seenLocs = new Set(urlNodes.map((n) => n.loc));
    for (const entry of rows) {
      const locales: SupportedLocale[] = [];
      if (entry.locales_csv) {
        for (const rawLoc of entry.locales_csv.split(",")) {
          const loc = rawLoc as SupportedLocale;
          if (enabledLocales.includes(loc) && !locales.includes(loc)) {
            locales.push(loc);
          }
        }
      }
      if (locales.length === 0) continue;

      const basePath = entry.type === "page" ? `/${entry.slug}` : `/post/${entry.slug}`;
      const alternates = locales.map((loc) => ({
        hreflang: loc,
        href: `${origin}${buildLocalizedPath(basePath, loc, defaultLocale)}`,
      }));
      for (const alt of alternates) {
        if (!seenLocs.has(alt.href)) {
          seenLocs.add(alt.href);
          urlNodes.push({
            loc: alt.href,
            lastmod: entry.updated_at.slice(0, 10),
            alternates,
          });
        }
      }
    }

    const xml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">',
      ...urlNodes.map((node) => {
        const inner = [
          `    <loc>${escapeXml(node.loc)}</loc>`,
          node.lastmod ? `    <lastmod>${escapeXml(node.lastmod)}</lastmod>` : "",
          ...node.alternates.map(
            (alt) =>
              `    <xhtml:link rel="alternate" hreflang="${escapeXml(alt.hreflang)}" href="${escapeXml(alt.href)}" />`,
          ),
        ]
          .filter(Boolean)
          .join("\n");
        return `  <url>\n${inner}\n  </url>`;
      }),
      "</urlset>",
    ].join("\n");

    return c.body(xml, 200, {
      "Content-Type": "application/xml; charset=utf-8",
      ...createPublicCacheHeaders({ maxAge: 300, sMaxAge: 600, cacheEpoch }),
    });
  });

  async function serveBlob(c: {
    req: { raw: Request; path: string; method: string };
    env: ServerEnv["Bindings"];
    text: (t: string, s: 400 | 404 | 500) => Response;
  }) {
    const key = decodeBlobKey(c.req.path);
    if (!key) {
      return c.text("Bad Request", 400);
    }
    const method = c.req.method === "HEAD" ? "HEAD" : "GET";

    const mediaCacheControl = await readCachedMediaCacheControl(c.env.DB);
    const cacheOverride =
      mediaCacheControl !== DEFAULT_MEDIA_CACHE_CONTROL ? mediaCacheControl : undefined;

    if (
      method === "GET" &&
      !key.startsWith("_variants/") &&
      !(key.toLowerCase().endsWith(".gif") && !resolveImagesBinding(c.env))
    ) {
      const reqUrl = new URL(c.req.raw.url);
      const rawW = reqUrl.searchParams.get("w") ?? reqUrl.searchParams.get("width");
      if (rawW) {
        const w = Number.parseInt(rawW, 10);
        if (Number.isFinite(w) && w >= 16 && w <= 4096) {
          for (const preset of getFallbackPresetsForWidth(w)) {
            const variantKey = buildVariantStorageKey(key, preset);
            const variantRes = await serveBlobKey(variantKey, "GET", c.env, mediaCacheControl);
            if (variantRes) {
              const headers = new Headers(variantRes.headers);
              headers.set("X-Rin-Image-Transform", `pregenerated-${preset}`);
              return new Response(variantRes.body, {
                status: variantRes.status,
                statusText: variantRes.statusText,
                headers,
              });
            }
          }
        }
      }
    }

    const res = await serveBlobKey(key, method, c.env, cacheOverride);
    if (!res) {
      return c.text("Not Found", 404);
    }
    if (method === "GET") {
      return maybeTransformImageResponse(c.env, c.req.raw, res);
    }
    return res;
  }

  app.get("/blob/*", serveBlob);

  return app;
}
