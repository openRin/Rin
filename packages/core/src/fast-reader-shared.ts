import {
  buildMediaVariantsLookup,
  type FriendDTO,
  type FriendStatus,
  type ImageDisplaySize,
  lookupVariantsForUrl,
  type MediaVariantDTO,
  type MediaVariantPreset,
  type MediaVariantsLookup,
  type MomentDTO,
  type MomentTranslationsMap,
  type NavPageItem,
  type PublicSiteConfig,
  resolveImageSource,
  rewriteResponsiveImagesInHtml,
  type SupportedLocale,
} from "@openrin/contracts/lite";
import { DEFAULT_PUBLIC_SITE_CONFIG, parseSiteSettingsRows } from "./settings.ts";

export { SETTING_KEYS } from "./settings.ts";

export const SITE_SQL = "SELECT key, value_json FROM site_settings WHERE is_public = 1";
export const NAV_PAGES_SQL =
  "SELECT e.id, e.slug, t.locale, t.title FROM entries e INNER JOIN entry_translations t ON t.entry_id = e.id WHERE e.type = 'page' AND e.status = 'published' AND e.listed = 1 ORDER BY e.pinned DESC, e.id ASC, t.sort_order ASC, t.id ASC";

export type FastD1Client = D1Database | D1DatabaseSession;

export function getReadSession(d1: D1Database): FastD1Client {
  return typeof d1.withSession === "function" ? d1.withSession("first-unconstrained") : d1;
}

export function safeJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function isCjkCode(code: number): boolean {
  return (
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0x3040 && code <= 0x309f) ||
    (code >= 0x30a0 && code <= 0x30ff) ||
    (code >= 0xf900 && code <= 0xfaff)
  );
}

function isWhitespaceCode(code: number): boolean {
  return code <= 32 || code === 0x3000 || code === 0x00a0 || code === 0xfeff;
}

export function estimateReadingMinutes(plainText: string): number {
  let cjkCount = 0;
  let wordCount = 0;
  let inWord = false;
  for (let i = 0; i < plainText.length; i++) {
    const code = plainText.charCodeAt(i);
    if (isCjkCode(code)) {
      cjkCount++;
      inWord = false;
    } else if (isWhitespaceCode(code)) {
      inWord = false;
    } else if (!inWord) {
      wordCount++;
      inWord = true;
    }
  }
  if (cjkCount === 0 && wordCount === 0) return 1;
  return Math.max(1, Math.ceil(cjkCount / 300 + wordCount / 220));
}

export function estimateReadingMinutesFromLengths(charLen: number, byteLen: number): number {
  if (charLen <= 0) return 1;
  const cjkApprox = Math.max(0, Math.floor((byteLen - charLen) / 2));
  const nonCjkChars = Math.max(0, charLen - cjkApprox);
  const wordsApprox = nonCjkChars / 5.5;
  return Math.max(1, Math.ceil(cjkApprox / 300 + wordsApprox / 220));
}

export interface RawNavPageRow {
  id: number;
  slug: string;
  locale: string;
  title: string;
}

export function buildNavPages(rows: ReadonlyArray<RawNavPageRow>): NavPageItem[] {
  const byId = new Map<number, NavPageItem>();
  for (const row of rows) {
    let item = byId.get(row.id);
    if (!item) {
      item = { slug: row.slug, titles: {}, defaultTitle: row.title };
      byId.set(row.id, item);
    }
    item.titles[row.locale] = row.title;
  }
  return [...byId.values()];
}

export function appendSiteBatch(session: FastD1Client, stmts: D1PreparedStatement[]): void {
  stmts.push(session.prepare(SITE_SQL), session.prepare(NAV_PAGES_SQL));
}

export function parseSiteBatch(
  results: ReadonlyArray<D1Result<unknown>>,
  variantsByUrl?: MediaVariantsLookup,
): PublicSiteConfig {
  const site = parseSiteResult(
    (results[0]?.results ?? []) as Array<{ key: string; value_json: string }>,
  );
  const navPages = buildNavPages((results[1]?.results ?? []) as RawNavPageRow[]);
  if (!variantsByUrl || variantsByUrl.size === 0) {
    return { ...site, navPages };
  }
  return {
    ...site,
    siteAvatar:
      resolveVariantUrlOrOriginal(site.siteAvatar, "xs", variantsByUrl) ?? site.siteAvatar,
    siteFavicon: site.siteFavicon
      ? (resolveVariantUrlOrOriginal(site.siteFavicon, "xs", variantsByUrl) ?? site.siteFavicon)
      : "",
    navPages,
  };
}

export function parseSiteResult(
  rows: ReadonlyArray<{ key: string; value_json: string }>,
): PublicSiteConfig {
  if (rows.length === 0) return DEFAULT_PUBLIC_SITE_CONFIG;
  return parseSiteSettingsRows(rows.map((r) => ({ key: r.key, valueJson: r.value_json })));
}

const SITE_MEDIA_VARIANTS_SQL =
  "SELECT a.url AS asset_url, v.id, v.asset_id, v.preset, v.width, v.height, v.key, v.url, v.mime_type, v.size_bytes, v.created_at FROM media_variants v INNER JOIN media_assets a ON a.id = v.asset_id WHERE a.url IN (SELECT json_extract(value_json, '$') FROM site_settings WHERE key IN ('site.avatar', 'site.favicon') AND json_valid(value_json)) ORDER BY v.width ASC";

export async function fetchSiteContextFast(d1: D1Database): Promise<PublicSiteConfig> {
  const session = getReadSession(d1);
  try {
    const results = await session.batch([
      session.prepare(SITE_SQL),
      session.prepare(NAV_PAGES_SQL),
      session.prepare(SITE_MEDIA_VARIANTS_SQL),
    ]);
    const variantRows = (results[2]?.results ?? []) as RawMediaVariantLookupRow[];
    return parseSiteBatch(results, parseMediaVariantsLookup(variantRows));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("no such table: media_variants") || msg.includes("no such column: width")) {
      try {
        const results = await session.batch([
          session.prepare(SITE_SQL),
          session.prepare(NAV_PAGES_SQL),
        ]);
        return parseSiteBatch(results);
      } catch {
        return DEFAULT_PUBLIC_SITE_CONFIG;
      }
    }
    return DEFAULT_PUBLIC_SITE_CONFIG;
  }
}

interface RawFriendRow {
  id: number;
  name: string;
  description: string;
  avatar_url: string;
  site_url: string;
  rss_url: string | null;
  status: string;
  health_status: string;
  last_checked_at: string | null;
  sort_order: number;
  created_at: string;
}

export const MEDIA_VARIANTS_LOOKUP_SQL =
  "SELECT a.url AS asset_url, v.id, v.asset_id, v.preset, v.width, v.height, v.key, v.url, v.mime_type, v.size_bytes, v.created_at FROM media_variants v INNER JOIN media_assets a ON a.id = v.asset_id ORDER BY v.width ASC";

const HTML_IMG_SRC_RE = /\bsrc=["']([^"']+)["']/gi;

export function extractImageUrlsFromHtml(html: string | null | undefined): string[] {
  if (!html?.includes("src=")) return [];
  const urls: string[] = [];
  HTML_IMG_SRC_RE.lastIndex = 0;
  let match: RegExpExecArray | null = HTML_IMG_SRC_RE.exec(html);
  while (match !== null) {
    if (match[1]) urls.push(match[1]);
    match = HTML_IMG_SRC_RE.exec(html);
  }
  return urls;
}

export function collectCandidateMediaUrls(urls: Iterable<string | null | undefined>): string[] {
  const candidates = new Set<string>();
  for (const raw of urls) {
    if (!raw) continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    candidates.add(trimmed);
    const qIdx = trimmed.indexOf("?");
    const hIdx = trimmed.indexOf("#");
    const cut = qIdx === -1 ? hIdx : hIdx === -1 ? qIdx : Math.min(qIdx, hIdx);
    const withoutQuery = cut === -1 ? trimmed : trimmed.slice(0, cut);
    if (withoutQuery) {
      candidates.add(withoutQuery);
      const blobIdx = withoutQuery.indexOf("/blob/");
      if (blobIdx >= 0) {
        candidates.add(withoutQuery.slice(blobIdx));
      }
    }
  }
  return [...candidates];
}

export function buildMediaVariantsQueryStatements(
  session: FastD1Client,
  urls: Iterable<string | null | undefined>,
): D1PreparedStatement[] {
  const candidates = collectCandidateMediaUrls(urls);
  if (candidates.length === 0) return [];
  const CHUNK = 80;
  const stmts: D1PreparedStatement[] = [];
  for (let i = 0; i < candidates.length; i += CHUNK) {
    const chunk = candidates.slice(i, i + CHUNK);
    const placeholders = chunk.map(() => "?").join(", ");
    stmts.push(
      session
        .prepare(
          `SELECT a.url AS asset_url, v.id, v.asset_id, v.preset, v.width, v.height, v.key, v.url, v.mime_type, v.size_bytes, v.created_at FROM media_variants v INNER JOIN media_assets a ON a.id = v.asset_id WHERE a.url IN (${placeholders}) ORDER BY v.width ASC`,
        )
        .bind(...chunk),
    );
  }
  return stmts;
}

export async function fetchMediaVariantsForUrls(
  session: FastD1Client,
  urls: Iterable<string | null | undefined>,
): Promise<Map<string, readonly MediaVariantDTO[]>> {
  const stmts = buildMediaVariantsQueryStatements(session, urls);
  if (stmts.length === 0) return new Map();

  try {
    const results = stmts.length === 1 ? [await stmts[0]!.all()] : await session.batch(stmts);
    const rows: RawMediaVariantLookupRow[] = [];
    for (const res of results) {
      if (res.results) {
        rows.push(...(res.results as RawMediaVariantLookupRow[]));
      }
    }
    return parseMediaVariantsLookup(rows);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!msg.includes("no such table: media_variants") && !msg.includes("no such column: width")) {
      throw err;
    }
    return new Map();
  }
}

interface RawMediaVariantLookupRow {
  asset_url: string;
  id: number;
  asset_id: number;
  preset: string;
  width: number;
  height: number;
  key: string;
  url: string;
  mime_type: string;
  size_bytes: number;
  created_at: string;
}

export function parseMediaVariantsLookup(
  rows: ReadonlyArray<RawMediaVariantLookupRow>,
): Map<string, readonly MediaVariantDTO[]> {
  if (rows.length === 0) return new Map();
  const grouped = new Map<string, MediaVariantDTO[]>();
  for (const row of rows) {
    const list = grouped.get(row.asset_url) ?? [];
    list.push({
      id: row.id,
      assetId: row.asset_id,
      preset: row.preset as MediaVariantPreset,
      width: Number(row.width),
      height: Number(row.height),
      key: row.key,
      url: row.url,
      mimeType: row.mime_type,
      sizeBytes: Number(row.size_bytes),
      createdAt: row.created_at,
    });
    grouped.set(row.asset_url, list);
  }
  return buildMediaVariantsLookup(
    Array.from(grouped.entries(), ([url, variants]) => ({ url, variants })),
  );
}

export async function runBatchWithMediaVariants(
  session: FastD1Client,
  baseStmts: D1PreparedStatement[],
): Promise<{
  results: D1Result<unknown>[];
  variantsByUrl: Map<string, readonly MediaVariantDTO[]>;
}> {
  try {
    const allResults = await session.batch([
      ...baseStmts,
      session.prepare(MEDIA_VARIANTS_LOOKUP_SQL),
    ]);
    const variantRows = (allResults[baseStmts.length]?.results ?? []) as RawMediaVariantLookupRow[];
    return {
      results: allResults.slice(0, baseStmts.length),
      variantsByUrl: parseMediaVariantsLookup(variantRows),
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!msg.includes("no such table: media_variants") && !msg.includes("no such column: width")) {
      throw err;
    }
    const results = await session.batch(baseStmts);
    return { results, variantsByUrl: new Map() };
  }
}

export function resolveVariantUrlOrOriginal(
  url: string | null | undefined,
  size: ImageDisplaySize,
  variantsByUrl: MediaVariantsLookup,
): string | null {
  if (!url) return null;
  const variants = lookupVariantsForUrl(url, variantsByUrl);
  if (!variants || variants.length === 0) return url;
  return resolveImageSource(url, { size, variants }).src;
}

export async function fetchFriendsPageFast(
  d1: D1Database,
  preloadedSite?: PublicSiteConfig,
): Promise<{ site: PublicSiteConfig; friends: FriendDTO[] }> {
  const session = getReadSession(d1);
  const stmts: D1PreparedStatement[] = [];
  if (!preloadedSite) appendSiteBatch(session, stmts);
  stmts.push(
    session.prepare(
      "SELECT id, name, description, avatar_url, site_url, rss_url, status, health_status, last_checked_at, sort_order, created_at FROM friends WHERE status = 'approved' ORDER BY sort_order ASC, id DESC",
    ),
  );
  try {
    const results = await session.batch(stmts);
    const offset = preloadedSite ? 0 : 2;
    const rawSite = preloadedSite ?? parseSiteBatch(results);
    const friendRows = (results[offset]?.results ?? []) as RawFriendRow[];
    const urls: Array<string | null | undefined> = preloadedSite
      ? []
      : [rawSite.siteAvatar, rawSite.siteFavicon];
    for (const r of friendRows) urls.push(r.avatar_url);
    const variantsByUrl = await fetchMediaVariantsForUrls(session, urls);
    const site = preloadedSite ?? parseSiteBatch(results, variantsByUrl);
    return {
      site,
      friends: friendRows.map((r) => ({
        id: r.id,
        name: r.name,
        description: r.description ?? "",
        avatarUrl: resolveVariantUrlOrOriginal(r.avatar_url, "xs", variantsByUrl) ?? r.avatar_url,
        siteUrl: r.site_url,
        rssUrl: r.rss_url ?? null,
        status: r.status as FriendStatus,
        healthStatus: r.health_status,
        lastCheckedAt: r.last_checked_at ?? null,
        sortOrder: Number(r.sort_order ?? 0),
        createdAt: r.created_at,
      })),
    };
  } catch {
    return { site: preloadedSite ?? DEFAULT_PUBLIC_SITE_CONFIG, friends: [] };
  }
}

interface RawMomentRow {
  id: number;
  author_id: number;
  content_md: string;
  rendered_html: string;
  media_json: string;
  translations_json: string | null;
  created_at: string;
  updated_at: string;
  display_name: string;
  avatar_url: string | null;
}

export async function fetchMomentsPageFast(
  d1: D1Database,
  options?: { limit?: number; offset?: number; preloadedSite?: PublicSiteConfig },
): Promise<{
  site: PublicSiteConfig;
  localizeMoments: (locale?: SupportedLocale) => { items: MomentDTO[]; total: number };
}> {
  const limit = options?.limit ?? 50;
  const offset = options?.offset ?? 0;
  const preloadedSite = options?.preloadedSite;
  const session = getReadSession(d1);
  const stmts: D1PreparedStatement[] = [];
  if (!preloadedSite) appendSiteBatch(session, stmts);
  stmts.push(
    session
      .prepare(
        "SELECT m.id, m.author_id, m.content_md, m.rendered_html, m.media_json, m.translations_json, m.created_at, m.updated_at, u.display_name, u.avatar_url FROM moments m INNER JOIN users u ON m.author_id = u.id ORDER BY m.created_at DESC, m.id DESC LIMIT ? OFFSET ?",
      )
      .bind(limit, offset),
    session.prepare("SELECT COUNT(*) AS total FROM moments"),
  );
  try {
    const results = await session.batch(stmts);
    const idx = preloadedSite ? 0 : 2;
    const rawSite = preloadedSite ?? parseSiteBatch(results);
    const momentRows = (results[idx]?.results ?? []) as RawMomentRow[];
    const countRow = (results[idx + 1]?.results?.[0] ?? null) as { total?: number } | null;
    const total = Number(countRow?.total ?? momentRows.length);

    const parsedMoments = momentRows.map((r) => {
      const translations = safeJson<MomentTranslationsMap>(r.translations_json, {});
      const rawMedia = safeJson<string[]>(r.media_json, []);
      return { r, translations, rawMedia };
    });

    const urls: Array<string | null | undefined> = preloadedSite
      ? []
      : [rawSite.siteAvatar, rawSite.siteFavicon];
    for (const { r, translations, rawMedia } of parsedMoments) {
      urls.push(r.avatar_url, ...rawMedia, ...extractImageUrlsFromHtml(r.rendered_html));
      for (const tr of Object.values(translations)) {
        if (tr?.renderedHtml) urls.push(...extractImageUrlsFromHtml(tr.renderedHtml));
      }
    }
    const variantsByUrl = await fetchMediaVariantsForUrls(session, urls);
    const site = preloadedSite ?? parseSiteBatch(results, variantsByUrl);

    return {
      site,
      localizeMoments(locale?: SupportedLocale) {
        const items: MomentDTO[] = parsedMoments.map(({ r, translations, rawMedia }) => {
          const localized = locale ? translations[locale] : undefined;
          const rawHtml = localized?.contentMd ? localized.renderedHtml : r.rendered_html;
          return {
            id: r.id,
            authorId: r.author_id,
            authorName: r.display_name,
            authorAvatar: resolveVariantUrlOrOriginal(r.avatar_url, "xs", variantsByUrl),
            contentMd: localized?.contentMd ? localized.contentMd : r.content_md,
            renderedHtml: rewriteResponsiveImagesInHtml(rawHtml, "md", variantsByUrl),
            media: rawMedia.map((u) => resolveVariantUrlOrOriginal(u, "md", variantsByUrl) ?? u),
            translations,
            createdAt: r.created_at,
            updatedAt: r.updated_at,
          };
        });
        return { items, total };
      },
    };
  } catch {
    return {
      site: preloadedSite ?? DEFAULT_PUBLIC_SITE_CONFIG,
      localizeMoments: () => ({ items: [], total: 0 }),
    };
  }
}
