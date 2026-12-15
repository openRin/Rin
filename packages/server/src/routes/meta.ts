import {
  fetchPublishedEntriesBatchFast,
  getReadSession,
  readSetting,
  SETTING_KEYS,
} from "@openrin/core";
import { buildLocalizedPath } from "@openrin/i18n";
import type { ServerEnv } from "../env.ts";
import { maybeTransformImageResponse } from "../image-transform.ts";
import { Router } from "../router.ts";
import { buildSafeBlobHeaders, fetchS3Object, resolveR2Bucket } from "../storage.ts";
import { serverTimingMiddleware } from "../timing.ts";
import type { StoredStorageConfig } from "./admin-settings.ts";
import { registerFeedRoutes } from "./feeds.ts";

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

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function createPublicMetaApp() {
  const app = new Router<ServerEnv>();
  app.use("*", serverTimingMiddleware);

  registerFeedRoutes(app);

  const FAVICON_CACHE_CONTROL = "public, max-age=300, stale-while-revalidate=3600";

  async function serveBlobKey(
    key: string,
    method: "GET" | "HEAD",
    env: ServerEnv["Bindings"],
    cacheControl?: string,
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
        headObj.writeHttpMetadata(sourceHeaders);
        if (headObj.httpEtag) sourceHeaders.set("ETag", headObj.httpEtag);
        sourceHeaders.set("Content-Length", String(headObj.size));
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
      return new Response(obj.body, { status: 200, headers: applyHeaders(sourceHeaders) });
    }

    const s3Cfg = await readSetting<StoredStorageConfig | null>(
      getReadSession(env.DB) as unknown as D1Database,
      SETTING_KEYS.STORAGE_S3,
      null,
    );
    if (!s3Cfg?.s3Endpoint || !s3Cfg.s3Bucket || !s3Cfg.s3AccessKeyId || !s3Cfg.s3SecretAccessKey) {
      return null;
    }

    const res = await fetchS3Object(s3Cfg, key, method);
    if (!res) {
      return null;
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
    let siteFavicon = "";
    try {
      const session = getReadSession(c.env.DB);
      const row = await session
        .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
        .bind(SETTING_KEYS.SITE_FAVICON)
        .first<{ value_json?: string }>();
      if (row?.value_json) {
        const parsed = JSON.parse(row.value_json);
        if (typeof parsed === "string") {
          siteFavicon = parsed.trim();
        }
      }
    } catch {
      siteFavicon = "";
    }

    if (siteFavicon.startsWith("/blob/")) {
      const key = decodeBlobKey(siteFavicon);
      if (key) {
        const blobRes = await serveBlobKey(key, method, c.env, FAVICON_CACHE_CONTROL);
        if (blobRes) return blobRes;
      }
    } else if (/^https?:\/\//i.test(siteFavicon)) {
      return new Response(null, {
        status: 302,
        headers: {
          Location: siteFavicon,
          "Cache-Control": "public, max-age=300",
        },
      });
    }

    if (c.env.ASSETS) {
      const assetRes = await c.env.ASSETS.fetch(
        new Request(new URL("/favicon.png", c.req.url), { method }),
      );
      if (assetRes.status !== 404) {
        const headers = new Headers(assetRes.headers);
        headers.set("Cache-Control", FAVICON_CACHE_CONTROL);
        return new Response(method === "HEAD" ? null : assetRes.body, {
          status: assetRes.status,
          statusText: assetRes.statusText,
          headers,
        });
      }
    }

    if (c.req.path === "/favicon.png") {
      return c.text("Not Found", 404);
    }
    return new Response(null, {
      status: 302,
      headers: {
        Location: "/favicon.png",
        "Cache-Control": "public, max-age=300",
      },
    });
  }

  for (const faviconPath of ["/favicon.ico", "/favicon.png", "/apple-touch-icon.png"] as const) {
    app.get(faviconPath, serveDynamicFavicon);
    app.on("HEAD", faviconPath, serveDynamicFavicon);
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
      "Cache-Control": "public, max-age=3600",
    });
  });

  app.get("/sitemap.xml", async (c) => {
    const origin = new URL(c.req.url).origin;
    const rawDb = c.get("rawDb");
    const [postsBatch, pagesBatch] = await Promise.all([
      fetchPublishedEntriesBatchFast(rawDb, { type: "post" }),
      fetchPublishedEntriesBatchFast(rawDb, { type: "page" }),
    ]);
    const site = postsBatch.site;
    const defaultLocale = site.i18n.defaultLocale;

    interface SitemapUrlNode {
      loc: string;
      lastmod?: string;
      alternates: Array<{ hreflang: string; href: string }>;
    }

    const urlNodes: SitemapUrlNode[] = [];
    const homeAlternates = site.i18n.enabledLocales.map((loc) => ({
      hreflang: loc,
      href: `${origin}${buildLocalizedPath("/", loc, defaultLocale)}`,
    }));

    for (const alt of homeAlternates) {
      urlNodes.push({ loc: alt.href, alternates: homeAlternates });
    }

    const postsRes = postsBatch.mapEntries(defaultLocale);
    const pagesRes = pagesBatch.mapEntries(defaultLocale);

    const seenLocs = new Set(urlNodes.map((n) => n.loc));
    for (const entry of [...postsRes.items.slice(0, 500), ...pagesRes.items.slice(0, 200)]) {
      const basePath = entry.type === "page" ? `/${entry.slug}` : `/post/${entry.slug}`;
      const locales = entry.availableLocales.filter((loc) =>
        site.i18n.enabledLocales.includes(loc),
      );
      const alternates = locales.map((loc) => ({
        hreflang: loc,
        href: `${origin}${buildLocalizedPath(basePath, loc, defaultLocale)}`,
      }));
      for (const alt of alternates) {
        if (!seenLocs.has(alt.href)) {
          seenLocs.add(alt.href);
          urlNodes.push({
            loc: alt.href,
            lastmod: entry.updatedAt.slice(0, 10),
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
      "Cache-Control": "public, max-age=600",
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
    const res = await serveBlobKey(key, method, c.env);
    if (!res) {
      return c.text("Not Found", 404);
    }
    if (method === "GET") {
      return maybeTransformImageResponse(c.env, c.req.raw, res);
    }
    return res;
  }

  app.get("/blob/*", serveBlob);
  app.on("HEAD", "/blob/*", serveBlob);

  return app;
}
