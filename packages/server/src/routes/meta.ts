import { DirectDataProvider } from "@rin/core";
import { createDb } from "@rin/db";
import { buildLocalizedPath } from "@rin/i18n";
import { Hono } from "hono";
import type { RinEnv } from "../env.ts";

const SAFE_BLOB_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/avif",
]);

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function createPublicMetaApp() {
  const app = new Hono<{ Bindings: RinEnv }>();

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
    const provider = new DirectDataProvider(createDb(c.env.DB));
    const site = await provider.getSiteContext();
    const urls: string[] = [];

    for (const locale of site.i18n.enabledLocales) {
      urls.push(`${origin}${buildLocalizedPath("/", locale, site.i18n.defaultLocale)}`);
      const { items } = await provider.listPublishedEntries({
        locale,
        type: "post",
        limit: 100,
        offset: 0,
      });
      for (const item of items) {
        const path = buildLocalizedPath(`/post/${item.slug}`, item.locale, site.i18n.defaultLocale);
        urls.push(`${origin}${path}`);
      }
    }

    const deduped = [...new Set(urls)];
    const xml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
      ...deduped.map((loc) => `  <url><loc>${escapeXml(loc)}</loc></url>`),
      "</urlset>",
    ].join("\n");

    return c.body(xml, 200, {
      "Content-Type": "application/xml; charset=utf-8",
      "Cache-Control": "public, max-age=600",
    });
  });

  app.get("/blob/*", async (c) => {
    if (!c.env.MEDIA_BUCKET) {
      return c.text("Not Found", 404);
    }

    const key = c.req.path.replace(/^\/blob\//, "");
    if (!key || key.includes("..")) {
      return c.text("Bad Request", 400);
    }

    const obj = await c.env.MEDIA_BUCKET.get(key);
    if (!obj) {
      return c.text("Not Found", 404);
    }

    const rawMime = obj.httpMetadata?.contentType ?? "";
    const contentType = SAFE_BLOB_MIME_TYPES.has(rawMime) ? rawMime : "application/octet-stream";

    return new Response(obj.body, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "public, max-age=31536000, immutable",
      },
    });
  });

  return app;
}
