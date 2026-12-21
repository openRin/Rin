import { PUBLIC_ENTRY_LISTED_SQL } from "@openrin/blog-core";
import {
  BLOG_SETTING_KEYS,
  buildEntryPath,
  DEFAULT_ENTRIES_CONFIG,
  normalizePostPermalinkFormat,
  type StoredEntriesConfig,
} from "@openrin/blog-core/contracts";
import type { SitemapUrlItem } from "@openrin/blog-core/events";
import { isMissingPinnedAtColumnError } from "@openrin/blog-core/fast-reader";
import type { I18nSettings, SupportedLocale } from "@openrin/contracts";
import type { Router, RouterContext } from "@openrin/contracts/router";
import {
  createPublicCacheHeaders,
  DEFAULT_I18N_SETTINGS,
  getReadSession,
  SETTING_KEYS,
} from "@openrin/core";
import { buildLocalizedPath } from "@openrin/i18n/routing";
import type { ServerEnv } from "@openrin/server";
import { escapeXml, safeJsonParse } from "@openrin/server/utils";
import { buildContentEtag, matchesIfNoneMatch } from "./http-etag.ts";
import { handleSitemapXslRequest } from "./sitemap-xsl.ts";

export { handleSitemapXslRequest };

function isMissingCategoriesTableError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /no such table:\s*categories\b/i.test(msg);
}

export async function handleSitemapRequest(c: RouterContext<ServerEnv>): Promise<Response> {
  const origin = new URL(c.req.url).origin;
  const session = getReadSession(c.env.DB);
  const buildBatch = (includePinnedAt: boolean, includeCategories: boolean) => {
    const order = includePinnedAt
      ? "ORDER BY e.pinned DESC, e.pinned_at DESC, e.published_at DESC, e.id DESC"
      : "ORDER BY e.pinned DESC, e.published_at DESC, e.id DESC";
    return [
      session
        .prepare("SELECT key, value_json FROM site_settings WHERE key IN (?, ?, ?, ?)")
        .bind(
          SETTING_KEYS.I18N_CONFIG,
          SETTING_KEYS.CACHE_EPOCH,
          SETTING_KEYS.MODULES_STATES,
          BLOG_SETTING_KEYS.ENTRIES_CONFIG,
        ),
      session.prepare(
        "SELECT e.id, e.slug, e.type, e.published_at, e.updated_at, " +
          "(SELECT GROUP_CONCAT(t.locale) FROM (SELECT locale FROM entry_translations WHERE entry_id = e.id ORDER BY sort_order ASC, id ASC) t) AS locales_csv " +
          `FROM entries e WHERE e.type = 'post' AND ${PUBLIC_ENTRY_LISTED_SQL} ` +
          `${order} LIMIT 500`,
      ),
      session.prepare(
        "SELECT e.id, e.slug, e.type, e.published_at, e.updated_at, " +
          "(SELECT GROUP_CONCAT(t.locale) FROM (SELECT locale FROM entry_translations WHERE entry_id = e.id ORDER BY sort_order ASC, id ASC) t) AS locales_csv " +
          `FROM entries e WHERE e.type = 'page' AND ${PUBLIC_ENTRY_LISTED_SQL} ` +
          `${order} LIMIT 200`,
      ),
      ...(includeCategories
        ? [
            session.prepare(
              "SELECT slug, updated_at FROM categories ORDER BY sort_order ASC, id ASC",
            ),
          ]
        : []),
    ];
  };
  let includePinnedAt = true;
  let includeCategories = true;
  let batchResults: D1Result[];
  while (true) {
    try {
      batchResults = await session.batch(buildBatch(includePinnedAt, includeCategories));
      break;
    } catch (err) {
      if (includePinnedAt && isMissingPinnedAtColumnError(err)) {
        includePinnedAt = false;
        continue;
      }
      if (includeCategories && isMissingCategoriesTableError(err)) {
        includeCategories = false;
        continue;
      }
      throw err;
    }
  }
  const [settingsRes, postsRes, pagesRes, catRes] = batchResults;

  const settingsMap = new Map(
    ((settingsRes?.results ?? []) as Array<{ key: string; value_json: string }>).map((r) => [
      r.key,
      r.value_json,
    ]),
  );
  const rawI18n = settingsMap.get(SETTING_KEYS.I18N_CONFIG);
  const i18n = safeJsonParse<I18nSettings>(rawI18n, DEFAULT_I18N_SETTINGS);
  const rawEpoch = safeJsonParse<number>(settingsMap.get(SETTING_KEYS.CACHE_EPOCH), 1);
  const permalinkFormat = normalizePostPermalinkFormat(
    safeJsonParse<Partial<StoredEntriesConfig>>(
      settingsMap.get(BLOG_SETTING_KEYS.ENTRIES_CONFIG),
      DEFAULT_ENTRIES_CONFIG,
    ).postPermalinkFormat,
  );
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
      published_at: string | null;
      updated_at: string;
      locales_csv: string | null;
    }>),
    ...((pagesRes?.results ?? []) as Array<{
      id: number;
      slug: string;
      type: string;
      published_at: string | null;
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

    const basePath = buildEntryPath(
      {
        id: entry.id,
        slug: entry.slug,
        type: entry.type,
        publishedAt: entry.published_at,
        updatedAt: entry.updated_at,
      },
      permalinkFormat,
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
          lastmod: entry.updated_at.slice(0, 10),
          alternates,
        });
      }
    }
  }

  const host = c.get("pluginHost");
  const extraUrls: SitemapUrlItem[] = host
    ? ((await host.kernel.events.waterfall("sitemap:urls", [])) as SitemapUrlItem[])
    : [];

  const modulesStates = safeJsonParse<Record<string, boolean>>(
    settingsMap.get(SETTING_KEYS.MODULES_STATES),
    {},
  );
  if (modulesStates.categories === true && !extraUrls.some((u) => u.path === "/categories")) {
    extraUrls.push({ path: "/categories", changefreq: "weekly", priority: 0.5 });
    const cats = (catRes?.results ?? []) as Array<{ slug: string; updated_at?: string | null }>;
    for (const cat of cats) {
      if (!cat.slug) continue;
      extraUrls.push({
        path: `/categories/${cat.slug}`,
        lastmod: cat.updated_at ? cat.updated_at.slice(0, 10) : undefined,
        changefreq: "weekly",
        priority: 0.4,
      });
    }
  }

  for (const item of extraUrls) {
    const cleanPath = item.path.startsWith("/") ? item.path : `/${item.path}`;
    const alternates = enabledLocales.map((loc) => ({
      hreflang: loc,
      href: `${origin}${buildLocalizedPath(cleanPath, loc, defaultLocale)}`,
    }));
    for (const alt of alternates) {
      if (!seenLocs.has(alt.href)) {
        seenLocs.add(alt.href);
        urlNodes.push({
          loc: alt.href,
          ...(item.lastmod ? { lastmod: item.lastmod } : {}),
          alternates,
        });
      }
    }
  }

  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<?xml-stylesheet type="text/xsl" href="/sitemap.xsl"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">',
    ...urlNodes.map((node) => {
      const inner = [
        `    <loc>${escapeXml(node.loc)}</loc>`,
        node.lastmod ? `    <lastmod>${escapeXml(node.lastmod)}</lastmod>` : "",
        ...(node.alternates.length > 1
          ? node.alternates.map(
              (alt) =>
                `    <xhtml:link rel="alternate" hreflang="${escapeXml(alt.hreflang)}" href="${escapeXml(alt.href)}" />`,
            )
          : []),
      ]
        .filter(Boolean)
        .join("\n");
      return `  <url>\n${inner}\n  </url>`;
    }),
    "</urlset>",
  ].join("\n");

  const etag = await buildContentEtag(xml);
  const cacheHeaders = createPublicCacheHeaders({ maxAge: 300, sMaxAge: 600, cacheEpoch });
  if (matchesIfNoneMatch(c.req.header("If-None-Match"), etag)) {
    return new Response(null, {
      status: 304,
      headers: { ETag: etag, ...cacheHeaders },
    });
  }
  return c.body(xml, 200, {
    "Content-Type": "application/xml; charset=utf-8",
    ETag: etag,
    ...cacheHeaders,
  });
}

export function registerSitemapRoute(app: Router<ServerEnv>): void {
  app.get("/sitemap.xml", handleSitemapRequest);
  app.get("/sitemap.xsl", handleSitemapXslRequest);
}
