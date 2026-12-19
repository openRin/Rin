import { fetchPublishedEntriesBatchFast } from "@openrin/blog-core";
import type { EntrySummaryDTO } from "@openrin/blog-core/contracts";
import type { PublicSiteConfig, SupportedLocale } from "@openrin/contracts";
import type { Router, RouterContext } from "@openrin/contracts/router";
import { createPublicCacheHeaders, isMissingTableError } from "@openrin/core";
import { buildLocalizedPath, normalizeLocaleTag } from "@openrin/i18n/routing";
import type { ServerEnv } from "@openrin/server";
import { escapeXml, stripInvalidXmlChars } from "@openrin/server/utils";

interface FeedItemWithHtml extends EntrySummaryDTO {
  renderedHtml: string;
}

const PROTECTED_FEED_NOTICE: Record<SupportedLocale, string> = {
  en: "This post is password-protected. Visit the original page to unlock it.",
  "zh-CN": "该文章已加密，请访问原文输入密码查看。",
  "zh-TW": "該文章已加密，請造訪原文輸入密碼檢視。",
  ja: "この記事はパスワードで保護されています。元のページでパスワードを入力してご覧ください。",
};

function stripCdataEnd(value: string): string {
  return stripInvalidXmlChars(value).replace(/]]>/g, "]]]]><![CDATA[>");
}

async function loadFeedData(
  d1: D1Database,
  localeParam?: string,
  host?: {
    kernel: {
      events: {
        waterfall<T>(event: "public:entries-contributors", initialValue: T): Promise<T>;
      };
    };
  },
): Promise<{
  site: PublicSiteConfig;
  locale: SupportedLocale | null;
  items: FeedItemWithHtml[];
}> {
  const requestedLocale = localeParam ? normalizeLocaleTag(localeParam) : undefined;
  if (localeParam && !requestedLocale) {
    const batch = await fetchPublishedEntriesBatchFast(d1, {
      type: "post",
      includeHtml: false,
      pagination: { limit: 1, offset: 0 },
    });
    return { site: batch.site, locale: null, items: [] };
  }
  const contributors = host
    ? ((await host.kernel.events.waterfall("public:entries-contributors", [])) as never[])
    : [];
  let batch: Awaited<ReturnType<typeof fetchPublishedEntriesBatchFast>>;
  try {
    batch = await fetchPublishedEntriesBatchFast(d1, {
      type: "post",
      includeHtml: true,
      pagination: {
        limit: 30,
        offset: 0,
        ...(requestedLocale ? { locale: requestedLocale } : {}),
      },
      contributors,
    });
  } catch (err) {
    if (isMissingTableError(err)) {
      return { site: {} as PublicSiteConfig, locale: null, items: [] };
    }
    throw err;
  }
  const site = batch.site;
  if (site.modules.entries === false) {
    return { site, locale: null, items: [] };
  }
  let locale: SupportedLocale | null = site.i18n.defaultLocale;
  if (requestedLocale) {
    locale = site.i18n.enabledLocales.includes(requestedLocale) ? requestedLocale : null;
  }
  if (!locale) {
    return { site, locale: null, items: [] };
  }
  const topItems = batch.mapEntries(locale).items.slice(0, 30);
  const items: FeedItemWithHtml[] = topItems.map((item) => ({
    ...item,
    summary: item.isProtected ? PROTECTED_FEED_NOTICE[locale] : item.summary,
    renderedHtml: item.isProtected
      ? ""
      : (batch.htmlByEntryLocale?.get(`${item.id}:${item.locale}`) ?? ""),
  }));

  return { site, locale, items };
}

export function registerFeedRoutes(app: Router<ServerEnv>): void {
  const handleRss = async (c: RouterContext<ServerEnv>) => {
    const origin = new URL(c.req.url).origin;
    const { site, locale, items } = await loadFeedData(
      c.get("rawDb"),
      c.req.param("locale"),
      c.get("pluginHost"),
    );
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
    const { site, locale, items } = await loadFeedData(
      c.get("rawDb"),
      c.req.param("locale"),
      c.get("pluginHost"),
    );
    if (!locale) {
      return c.text("Not Found", 404);
    }

    const feedUrl = `${origin}${buildLocalizedPath("/atom.xml", locale, site.i18n.defaultLocale)}`;
    const homeUrl = `${origin}${buildLocalizedPath("/", locale, site.i18n.defaultLocale)}`;
    const latestUpdated = items.reduce(
      (max, item) => (item.updatedAt > max ? item.updatedAt : max),
      items[0]?.updatedAt ?? new Date().toISOString(),
    );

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
    const { site, locale, items } = await loadFeedData(
      c.get("rawDb"),
      c.req.param("locale"),
      c.get("pluginHost"),
    );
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

    return c.body(JSON.stringify(jsonFeed), 200, {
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
