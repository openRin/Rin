import { DirectDataProvider, getReadSession, readSetting, SETTING_KEYS } from "@rin/core";
import { createDb } from "@rin/db";
import { buildLocalizedPath } from "@rin/i18n";
import { Hono } from "hono";
import type { ServerEnv } from "../env.ts";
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
  const app = new Hono<ServerEnv>();
  app.use("*", serverTimingMiddleware);

  registerFeedRoutes(app);

  app.get("/favicon.ico", (_c) => {
    return new Response(null, {
      status: 301,
      headers: {
        Location: "/favicon.png",
        "Cache-Control": "public, max-age=31536000, immutable",
      },
    });
  });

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
    const provider = new DirectDataProvider(
      createDb(getReadSession(c.get("rawDb")) as unknown as D1Database),
    );
    const site = await provider.getSiteContext();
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

    const [postsRes, pagesRes] = await Promise.all([
      provider.listPublishedEntries(
        {
          locale: defaultLocale,
          type: "post",
          limit: 500,
          offset: 0,
        },
        site,
      ),
      provider.listPublishedEntries(
        {
          locale: defaultLocale,
          type: "page",
          limit: 200,
          offset: 0,
        },
        site,
      ),
    ]);

    const seenLocs = new Set(urlNodes.map((n) => n.loc));
    for (const entry of [...postsRes.items, ...pagesRes.items]) {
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
    req: { path: string; method: string };
    env: ServerEnv["Bindings"];
    text: (t: string, s: 400 | 404 | 500) => Response;
  }) {
    const key = decodeBlobKey(c.req.path);
    if (!key) {
      return c.text("Bad Request", 400);
    }
    const method = c.req.method === "HEAD" ? "HEAD" : "GET";

    const r2 = resolveR2Bucket(c.env);
    if (r2) {
      if (method === "HEAD") {
        const headObj = await r2.bucket.head(key);
        if (!headObj) return c.text("Not Found", 404);
        const sourceHeaders = new Headers();
        headObj.writeHttpMetadata(sourceHeaders);
        if (headObj.httpEtag) sourceHeaders.set("ETag", headObj.httpEtag);
        sourceHeaders.set("Content-Length", String(headObj.size));
        return new Response(null, { status: 200, headers: buildSafeBlobHeaders(sourceHeaders) });
      }
      const obj = await r2.bucket.get(key);
      if (!obj) return c.text("Not Found", 404);
      const sourceHeaders = new Headers();
      if (typeof obj.writeHttpMetadata === "function") {
        obj.writeHttpMetadata(sourceHeaders);
      } else if (obj.httpMetadata?.contentType) {
        sourceHeaders.set("Content-Type", obj.httpMetadata.contentType);
      }
      if (obj.httpEtag) sourceHeaders.set("ETag", obj.httpEtag);
      if (typeof obj.size === "number") sourceHeaders.set("Content-Length", String(obj.size));
      return new Response(obj.body, { status: 200, headers: buildSafeBlobHeaders(sourceHeaders) });
    }

    const db = createDb(getReadSession(c.env.DB) as unknown as D1Database);
    const s3Cfg = await readSetting<StoredStorageConfig | null>(db, SETTING_KEYS.STORAGE_S3, null);
    if (!s3Cfg?.s3Endpoint || !s3Cfg.s3Bucket || !s3Cfg.s3AccessKeyId || !s3Cfg.s3SecretAccessKey) {
      return c.text("Not Found", 404);
    }

    const res = await fetchS3Object(s3Cfg, key, method);
    if (!res) {
      return c.text("Not Found", 404);
    }

    return new Response(method === "HEAD" ? null : res.body, {
      status: 200,
      headers: buildSafeBlobHeaders(res.headers),
    });
  }

  app.get("/blob/*", serveBlob);
  app.on("HEAD", "/blob/*", serveBlob);

  return app;
}
