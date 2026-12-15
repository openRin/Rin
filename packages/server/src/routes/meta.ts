import { DirectDataProvider, getReadSession } from "@rin/core";
import { createDb } from "@rin/db";
import { buildLocalizedPath } from "@rin/i18n";
import { Hono } from "hono";
import type { RinEnv, ServerEnv } from "../env.ts";
import { serverTimingMiddleware } from "../timing.ts";
import { registerFeedRoutes } from "./feeds.ts";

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
  const app = new Hono<ServerEnv>();
  app.use("*", serverTimingMiddleware);

  registerFeedRoutes(app);

  app.get("/favicon.ico", (_c) => {
    return new Response(null, {
      status: 301,
      headers: {
        Location: "/favicon.svg",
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
