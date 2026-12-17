import {
  type ImageDisplaySize,
  lookupVariantsForUrl,
  type MediaVariantsLookup,
  type NavPageItem,
  type PublicSiteConfig,
  resolveImageSource,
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

export function isMissingTableError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /no such (table|column)/i.test(msg);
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

export function parseSiteResult(
  rows: ReadonlyArray<{ key: string; value_json: string }>,
): PublicSiteConfig {
  if (rows.length === 0) return DEFAULT_PUBLIC_SITE_CONFIG;
  return parseSiteSettingsRows(rows.map((r) => ({ key: r.key, valueJson: r.value_json })));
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

export async function fetchSiteContextFast(d1: D1Database): Promise<PublicSiteConfig> {
  const session = getReadSession(d1);
  try {
    const results = await session.batch([
      session.prepare(SITE_SQL),
      session.prepare(NAV_PAGES_SQL),
    ]);
    return parseSiteBatch(results);
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
    try {
      const siteOnly = await session.prepare(SITE_SQL).all<{ key: string; value_json: string }>();
      return { ...parseSiteResult(siteOnly.results ?? []), navPages: [] };
    } catch (innerErr) {
      if (!isMissingTableError(innerErr)) throw innerErr;
      return DEFAULT_PUBLIC_SITE_CONFIG;
    }
  }
}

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
