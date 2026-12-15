import type { PublicSiteConfig, SupportedLocale } from "@rin/contracts";
import { createPublicCacheHeaders, DirectDataProvider, getReadSession } from "@rin/core";
import { createDb } from "@rin/db";
import { buildLocalizedPath, normalizeLocaleTag } from "@rin/i18n";
import type { Hono } from "hono";
import type { RinEnv } from "../env.ts";

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function stripCdataEnd(value: string): string {
  return value.replace(/]]>/g, "]]]]><![CDATA[>");
}

async function resolveLocaleAndSite(
  d1: D1Database,
  localeParam?: string,
): Promise<{
  provider: DirectDataProvider;
  site: PublicSiteConfig;
  locale: SupportedLocale | null;
}> {
  const provider = new DirectDataProvider(createDb(getReadSession(d1) as unknown as D1Database));
  const site = await provider.getSiteContext();
  if (!localeParam) {
    return { provider, site, locale: site.i18n.defaultLocale };
  }
  const normalized = normalizeLocaleTag(localeParam);
  if (!normalized || !site.i18n.enabledLocales.includes(normalized)) {
    return { provider, site, locale: null };
  }
  return { provider, site, locale: normalized };
}

export function registerFeedRoutes(app: Hono<{ Bindings: RinEnv }>): void {
  const handleRss = async (c: {
    req: { url: string; param: (k: string) => string | undefined };
    env: RinEnv;
    body: (data: string, status: number, headers: Record<string, string>) => Response;
    text: (data: string, status: number) => Response;
  }) => {
    const origin = new URL(c.req.url).origin;
    const { provider, site, locale } = await resolveLocaleAndSite(c.env.DB, c.req.param("locale"));
    if (!locale) {
      return c.text("Not Found", 404);
    }

    const { items } = await provider.listPublishedEntries(
      {
        locale,
        type: "post",
        limit: 30,
        offset: 0,
      },
      site,
    );
    const feedPath = buildLocalizedPath("/rss.xml", locale, site.i18n.defaultLocale);
    const homePath = buildLocalizedPath("/", locale, site.i18n.defaultLocale);

    const xml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">',
      "  <channel>",
      `    <title>${escapeXml(site.siteName)}</title>`,
      `    <link>${escapeXml(`${origin}${homePath}`)}</link>`,
      `    <description>${escapeXml(site.siteDescription)}</description>`,
      `    <language>${escapeXml(locale)}</language>`,
      `    <atom:link href="${escapeXml(`${origin}${feedPath}`)}" rel="self" type="application/rss+xml" />`,
      ...items.map((item) => {
        const entryUrl = `${origin}${buildLocalizedPath(`/post/${item.slug}`, locale, site.i18n.defaultLocale)}`;
        const pubDate = new Date(item.publishedAt ?? item.updatedAt).toUTCString();
        return [
          "    <item>",
          `      <title>${escapeXml(item.title)}</title>`,
          `      <link>${escapeXml(entryUrl)}</link>`,
          `      <guid isPermaLink="true">${escapeXml(entryUrl)}</guid>`,
          `      <pubDate>${escapeXml(pubDate)}</pubDate>`,
          `      <description><![CDATA[${stripCdataEnd(item.summary)}]]></description>`,
          "    </item>",
        ].join("\n");
      }),
      "  </channel>",
      "</rss>",
    ].join("\n");

    return c.body(xml, 200, {
      "Content-Type": "application/rss+xml; charset=utf-8",
      ...createPublicCacheHeaders({ maxAge: 300, sMaxAge: 600, cacheEpoch: site.cacheEpoch }),
    });
  };

  const handleAtom = async (c: {
    req: { url: string; param: (k: string) => string | undefined };
    env: RinEnv;
    body: (data: string, status: number, headers: Record<string, string>) => Response;
    text: (data: string, status: number) => Response;
  }) => {
    const origin = new URL(c.req.url).origin;
    const { provider, site, locale } = await resolveLocaleAndSite(c.env.DB, c.req.param("locale"));
    if (!locale) {
      return c.text("Not Found", 404);
    }

    const { items } = await provider.listPublishedEntries(
      {
        locale,
        type: "post",
        limit: 30,
        offset: 0,
      },
      site,
    );
    const feedUrl = `${origin}${buildLocalizedPath("/atom.xml", locale, site.i18n.defaultLocale)}`;
    const homeUrl = `${origin}${buildLocalizedPath("/", locale, site.i18n.defaultLocale)}`;
    const latestUpdated = items[0]?.updatedAt ?? new Date().toISOString();

    const xml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<feed xmlns="http://www.w3.org/2005/Atom">',
      `  <id>${escapeXml(homeUrl)}</id>`,
      `  <title>${escapeXml(site.siteName)}</title>`,
      `  <subtitle>${escapeXml(site.siteDescription)}</subtitle>`,
      `  <updated>${escapeXml(latestUpdated)}</updated>`,
      `  <link href="${escapeXml(homeUrl)}" />`,
      `  <link href="${escapeXml(feedUrl)}" rel="self" type="application/atom+xml" />`,
      ...items.map((item) => {
        const entryUrl = `${origin}${buildLocalizedPath(`/post/${item.slug}`, locale, site.i18n.defaultLocale)}`;
        return [
          "  <entry>",
          `    <id>${escapeXml(entryUrl)}</id>`,
          `    <title>${escapeXml(item.title)}</title>`,
          `    <link href="${escapeXml(entryUrl)}" />`,
          `    <published>${escapeXml(item.publishedAt ?? item.updatedAt)}</published>`,
          `    <updated>${escapeXml(item.updatedAt)}</updated>`,
          `    <author><name>${escapeXml(item.author.displayName)}</name></author>`,
          `    <summary>${escapeXml(item.summary)}</summary>`,
          "  </entry>",
        ].join("\n");
      }),
      "</feed>",
    ].join("\n");

    return c.body(xml, 200, {
      "Content-Type": "application/atom+xml; charset=utf-8",
      ...createPublicCacheHeaders({ maxAge: 300, sMaxAge: 600, cacheEpoch: site.cacheEpoch }),
    });
  };

  const handleJsonFeed = async (c: {
    req: { url: string; param: (k: string) => string | undefined };
    env: RinEnv;
    body: (data: string, status: number, headers: Record<string, string>) => Response;
    text: (data: string, status: number) => Response;
  }) => {
    const origin = new URL(c.req.url).origin;
    const { provider, site, locale } = await resolveLocaleAndSite(c.env.DB, c.req.param("locale"));
    if (!locale) {
      return c.text("Not Found", 404);
    }

    const { items } = await provider.listPublishedEntries(
      {
        locale,
        type: "post",
        limit: 30,
        offset: 0,
      },
      site,
    );
    const feedUrl = `${origin}${buildLocalizedPath("/feed.json", locale, site.i18n.defaultLocale)}`;
    const homeUrl = `${origin}${buildLocalizedPath("/", locale, site.i18n.defaultLocale)}`;

    const jsonFeed = {
      version: "https://jsonfeed.org/version/1.1",
      title: site.siteName,
      home_page_url: homeUrl,
      feed_url: feedUrl,
      description: site.siteDescription,
      language: locale,
      items: items.map((item) => {
        const url = `${origin}${buildLocalizedPath(`/post/${item.slug}`, locale, site.i18n.defaultLocale)}`;
        return {
          id: url,
          url,
          title: item.title,
          summary: item.summary,
          date_published: item.publishedAt ?? item.updatedAt,
          date_modified: item.updatedAt,
          authors: [{ name: item.author.displayName }],
          tags: item.tags.map((t) => t.name),
          language: item.locale,
        };
      }),
    };

    return c.body(JSON.stringify(jsonFeed, null, 2), 200, {
      "Content-Type": "application/feed+json; charset=utf-8",
      ...createPublicCacheHeaders({ maxAge: 300, sMaxAge: 600, cacheEpoch: site.cacheEpoch }),
    });
  };

  // Ensure DB import tree-shakes cleanly if unused directly
  void createDb;

  app.get("/rss.xml", (c) => handleRss(c));
  app.get("/:locale/rss.xml", (c) => handleRss(c));
  app.get("/atom.xml", (c) => handleAtom(c));
  app.get("/:locale/atom.xml", (c) => handleAtom(c));
  app.get("/feed.json", (c) => handleJsonFeed(c));
  app.get("/:locale/feed.json", (c) => handleJsonFeed(c));
}
