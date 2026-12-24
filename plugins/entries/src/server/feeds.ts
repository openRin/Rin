import {
  fetchPublishedEntriesBatchFast,
  isMissingAllowRawHtmlColumnError,
} from "@openrin/blog-core";
import type { EntrySummaryDTO } from "@openrin/blog-core/contracts";
import type { PublicSiteConfig, SupportedLocale } from "@openrin/contracts";
import type { Router, RouterContext } from "@openrin/contracts/router";
import { createPublicCacheHeaders, isMissingTableError } from "@openrin/core";
import { buildLocalizedPath, normalizeLocaleTag } from "@openrin/i18n/routing";
import { sanitizeRenderedHtml } from "@openrin/markdown/edge";
import type { ServerEnv } from "@openrin/server";
import { getActiveReadTraceDeps } from "@openrin/server/input-provenance";
import { escapeXml, stripInvalidXmlChars } from "@openrin/server/utils";
import { ensureEntriesTableProvenance } from "../provenance.ts";
import { buildContentEtag, matchesIfNoneMatch } from "./http-etag.ts";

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
  deps: Set<string> | undefined,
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
    return { site: {} as PublicSiteConfig, locale: null, items: [] };
  }
  ensureEntriesTableProvenance();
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
  deps?.add("site:siteName");
  deps?.add("site:siteDescription");
  const site = batch.site;
  if (batch.missingTables || site.modules.entries === false) {
    return { site, locale: null, items: [] };
  }
  const locale: SupportedLocale | null = requestedLocale
    ? site.i18n.enabledLocales.includes(requestedLocale)
      ? requestedLocale
      : null
    : site.i18n.defaultLocale;
  if (!locale) {
    return { site, locale: null, items: [] };
  }
  const rawEntries = batch.mapEntries(locale).items.slice(0, 30);
  for (const item of rawEntries) if (!item.isProtected) deps?.add(`entry:${item.id}`);
  const rawHtmlIds = new Set<number>();
  if (rawEntries.length > 0) {
    const idList = rawEntries.map((item) => item.id);
    const placeholders = idList.map(() => "?").join(", ");
    try {
      const res = await d1
        .prepare(
          `SELECT id FROM entries WHERE id IN (${placeholders}) AND COALESCE(allow_raw_html, 0) = 1`,
        )
        .bind(...idList)
        .all<{ id: number }>();
      for (const row of res.results ?? []) {
        rawHtmlIds.add(Number(row.id));
      }
    } catch (err) {
      if (!isMissingAllowRawHtmlColumnError(err) && !isMissingTableError(err)) {
        throw err;
      }
    }
  }
  const items: FeedItemWithHtml[] = await Promise.all(
    rawEntries.map(async (item) => {
      const rawHtml = item.isProtected
        ? ""
        : (batch.htmlByEntryLocale?.get(`${item.id}:${item.locale}`) ?? "");
      const safeHtml =
        rawHtml && rawHtmlIds.has(item.id)
          ? await sanitizeRenderedHtml(rawHtml, { allowStyleBlocks: false })
          : rawHtml;
      return {
        ...item,
        summary: item.isProtected ? PROTECTED_FEED_NOTICE[locale] : item.summary,
        renderedHtml: safeHtml,
      };
    }),
  );

  return { site, locale, items };
}

async function serveFeed(
  c: RouterContext<ServerEnv>,
  feedPathName: string,
  contentType: string,
  format: (ctx: {
    origin: string;
    site: PublicSiteConfig;
    locale: SupportedLocale;
    items: FeedItemWithHtml[];
    feedUrl: string;
    homeUrl: string;
    entryUrl: (item: FeedItemWithHtml) => string;
  }) => string,
): Promise<Response> {
  const localeParam = c.req.param("locale");
  if (localeParam && !normalizeLocaleTag(localeParam)) {
    return c.text("Not Found", 404);
  }
  const origin = new URL(c.req.url).origin;
  const { site, locale, items } = await loadFeedData(
    c.get("rawDb"),
    getActiveReadTraceDeps(c.env?.DB) ?? getActiveReadTraceDeps(c.get("rawDb")),
    localeParam,
    c.get("pluginHost"),
  );
  if (!locale) return c.text("Not Found", 404);
  const defaultLocale = site.i18n.defaultLocale;
  const body = format({
    origin,
    site,
    locale,
    items,
    feedUrl: `${origin}${buildLocalizedPath(feedPathName, locale, defaultLocale)}`,
    homeUrl: `${origin}${buildLocalizedPath("/", locale, defaultLocale)}`,
    entryUrl: (item) =>
      `${origin}${buildLocalizedPath(item.path ?? `/post/${item.slug}`, locale, defaultLocale)}`,
  });
  const etag = await buildContentEtag(body);
  const cacheHeaders = createPublicCacheHeaders({
    maxAge: 300,
    sMaxAge: 600,
    cacheEpoch: site.cacheEpoch,
  });
  if (matchesIfNoneMatch(c.req.header("If-None-Match"), etag)) {
    return new Response(null, {
      status: 304,
      headers: { ETag: etag, ...cacheHeaders },
    });
  }
  return c.body(body, 200, {
    "Content-Type": contentType,
    ETag: etag,
    ...cacheHeaders,
  });
}

export function handleRssRequest(c: RouterContext<ServerEnv>): Promise<Response> {
  return serveFeed(
    c,
    "/rss.xml",
    "application/rss+xml; charset=utf-8",
    ({ site, locale, items, feedUrl, homeUrl, entryUrl }) =>
      [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:content="http://purl.org/rss/1.0/modules/content/">',
        "  <channel>",
        `    <title>${escapeXml(site.siteName)}</title>`,
        `    <link>${escapeXml(homeUrl)}</link>`,
        `    <description>${escapeXml(site.siteDescription)}</description>`,
        `    <language>${escapeXml(locale)}</language>`,
        `    <atom:link href="${escapeXml(feedUrl)}" rel="self" type="application/rss+xml" />`,
        ...items.map((item) => {
          const url = entryUrl(item);
          return [
            "    <item>",
            `      <title>${escapeXml(item.title)}</title>`,
            `      <link>${escapeXml(url)}</link>`,
            `      <guid isPermaLink="true">${escapeXml(url)}</guid>`,
            `      <pubDate>${escapeXml(new Date(item.publishedAt ?? item.updatedAt).toUTCString())}</pubDate>`,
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
      ].join("\n"),
  );
}

export function handleAtomRequest(c: RouterContext<ServerEnv>): Promise<Response> {
  return serveFeed(
    c,
    "/atom.xml",
    "application/atom+xml; charset=utf-8",
    ({ site, items, feedUrl, homeUrl, entryUrl }) => {
      const latestUpdated = items.reduce(
        // biome-ignore lint/complexity/useMathMinMax: ISO-8601 string comparison
        (max, item) => (item.updatedAt > max ? item.updatedAt : max),
        items[0]?.updatedAt ?? new Date().toISOString(),
      );
      return [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<feed xmlns="http://www.w3.org/2005/Atom">',
        `  <id>${escapeXml(homeUrl)}</id>`,
        `  <title>${escapeXml(site.siteName)}</title>`,
        `  <subtitle>${escapeXml(site.siteDescription)}</subtitle>`,
        `  <updated>${escapeXml(latestUpdated)}</updated>`,
        `  <link href="${escapeXml(homeUrl)}" />`,
        `  <link href="${escapeXml(feedUrl)}" rel="self" type="application/atom+xml" />`,
        ...items.map((item) => {
          const url = entryUrl(item);
          return [
            "  <entry>",
            `    <id>${escapeXml(url)}</id>`,
            `    <title>${escapeXml(item.title)}</title>`,
            `    <link href="${escapeXml(url)}" />`,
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
    },
  );
}

export function handleJsonFeedRequest(c: RouterContext<ServerEnv>): Promise<Response> {
  return serveFeed(
    c,
    "/feed.json",
    "application/feed+json; charset=utf-8",
    ({ site, locale, items, feedUrl, homeUrl, entryUrl }) =>
      JSON.stringify({
        version: "https://jsonfeed.org/version/1.1",
        title: site.siteName,
        home_page_url: homeUrl,
        feed_url: feedUrl,
        description: site.siteDescription,
        language: locale,
        items: items.map((item) => {
          const url = entryUrl(item);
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
      }),
  );
}

export function registerFeedRoutes(app: Router<ServerEnv>): void {
  app.get("/rss.xml", (c) => handleRssRequest(c));
  app.get("/:locale/rss.xml", (c) => handleRssRequest(c));
  app.get("/atom.xml", (c) => handleAtomRequest(c));
  app.get("/:locale/atom.xml", (c) => handleAtomRequest(c));
  app.get("/feed.json", (c) => handleJsonFeedRequest(c));
  app.get("/:locale/feed.json", (c) => handleJsonFeedRequest(c));
}
