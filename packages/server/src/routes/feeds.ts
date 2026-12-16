import type { EntrySummaryDTO, PublicSiteConfig, SupportedLocale } from "@openrin/contracts";
import { createPublicCacheHeaders, fetchPublishedEntriesBatchFast } from "@openrin/core";
import { buildLocalizedPath, normalizeLocaleTag } from "@openrin/i18n";
import type { ServerEnv } from "../env.ts";
import type { Router, RouterContext } from "../router.ts";
import { escapeXml, stripInvalidXmlChars } from "../utils.ts";

interface FeedItemWithHtml extends EntrySummaryDTO {
  renderedHtml: string;
}

function stripCdataEnd(value: string): string {
  return stripInvalidXmlChars(value).replace(/]]>/g, "]]]]><![CDATA[>");
}

async function loadFeedData(
  d1: D1Database,
  localeParam?: string,
): Promise<{
  site: PublicSiteConfig;
  locale: SupportedLocale | null;
  items: FeedItemWithHtml[];
}> {
  const batch = await fetchPublishedEntriesBatchFast(d1, { type: "post" });
  const site = batch.site;
  let locale: SupportedLocale | null = site.i18n.defaultLocale;
  if (localeParam) {
    const normalized = normalizeLocaleTag(localeParam);
    locale = normalized && site.i18n.enabledLocales.includes(normalized) ? normalized : null;
  }
  if (!locale) {
    return { site, locale: null, items: [] };
  }
  const topItems = batch.mapEntries(locale).items.slice(0, 30);
  if (topItems.length === 0) {
    return { site, locale, items: [] };
  }

  const placeholders = topItems.map(() => "?").join(", ");
  const htmlRes = await d1
    .prepare(
      `SELECT entry_id, locale, rendered_html FROM entry_translations WHERE entry_id IN (${placeholders})`,
    )
    .bind(...topItems.map((item) => item.id))
    .all<{ entry_id: number; locale: string; rendered_html: string }>();

  const htmlMap = new Map<string, string>();
  for (const row of htmlRes.results ?? []) {
    htmlMap.set(`${row.entry_id}:${row.locale}`, row.rendered_html ?? "");
  }

  const items: FeedItemWithHtml[] = topItems.map((item) => ({
    ...item,
    renderedHtml: htmlMap.get(`${item.id}:${item.locale}`) ?? "",
  }));

  return { site, locale, items };
}

export function registerFeedRoutes(app: Router<ServerEnv>): void {
  const handleRss = async (c: RouterContext<ServerEnv>) => {
    const origin = new URL(c.req.url).origin;
    const { site, locale, items } = await loadFeedData(c.get("rawDb"), c.req.param("locale"));
    if (!locale) {
      return c.text("Not Found", 404);
    }

    const feedPath = buildLocalizedPath("/rss.xml", locale, site.i18n.defaultLocale);
    const homePath = buildLocalizedPath("/", locale, site.i18n.defaultLocale);

    const xml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:content="http://purl.org/rss/1.0/modules/content/">',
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
          ...(item.renderedHtml
            ? [
                `      <content:encoded><![CDATA[${stripCdataEnd(item.renderedHtml)}]]></content:encoded>`,
              ]
            : []),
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

  const handleAtom = async (c: RouterContext<ServerEnv>) => {
    const origin = new URL(c.req.url).origin;
    const { site, locale, items } = await loadFeedData(c.get("rawDb"), c.req.param("locale"));
    if (!locale) {
      return c.text("Not Found", 404);
    }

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
          ...(item.renderedHtml
            ? [`    <content type="html">${escapeXml(item.renderedHtml)}</content>`]
            : []),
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

  const handleJsonFeed = async (c: RouterContext<ServerEnv>) => {
    const origin = new URL(c.req.url).origin;
    const { site, locale, items } = await loadFeedData(c.get("rawDb"), c.req.param("locale"));
    if (!locale) {
      return c.text("Not Found", 404);
    }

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
          ...(item.renderedHtml ? { content_html: item.renderedHtml } : {}),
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

  app.get("/rss.xml", (c) => handleRss(c));
  app.get("/:locale/rss.xml", (c) => handleRss(c));
  app.get("/atom.xml", (c) => handleAtom(c));
  app.get("/:locale/atom.xml", (c) => handleAtom(c));
  app.get("/feed.json", (c) => handleJsonFeed(c));
  app.get("/:locale/feed.json", (c) => handleJsonFeed(c));
}
