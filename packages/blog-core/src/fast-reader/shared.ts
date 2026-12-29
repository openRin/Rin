import {
  type ImageDisplaySize,
  lookupVariantsForUrl,
  type MediaVariantsLookup,
  type PublicSiteConfig,
  resolveImageSource,
} from "@openrin/contracts/lite";
import {
  DEFAULT_PUBLIC_SITE_CONFIG,
  type FastD1Client,
  getReadSession,
  isMissingTableError,
  parseSiteResult,
  SETTING_KEYS,
  SITE_SQL,
  safeJson,
} from "@openrin/core";
import { BLOG_SETTING_KEYS } from "../contracts/blog-settings.ts";
import type { EntryType } from "../contracts/index.ts";
import type { PostPermalinkFormat } from "../permalink.ts";

export {
  type FastD1Client,
  getReadSession,
  isMissingTableError,
  parseSiteResult,
  SETTING_KEYS,
  SITE_SQL,
  safeJson,
};

export const SITE_BATCH_STMT_COUNT = 1;

const MISSING_TABLE_RE = /no such table/i;

// Unlike @openrin/core's isMissingTableError (which also matches "no such column"),
// this matches only missing tables so core column errors are never misclassified as plugin faults.
export function isMissingTableOnlyError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return MISSING_TABLE_RE.test(msg);
}

/**
 * Runs contributor `afterBatch` hooks in parallel, isolating missing-table errors
 * per contributor while propagating all other errors.
 */
export async function runContributorsAfterBatch<
  TState,
  TContributor extends {
    afterBatch?: (
      session: FastD1Client,
      ctx: { mediaUrls: readonly string[] },
      state: TState,
    ) => Promise<void>;
  },
>(
  contributors: readonly TContributor[],
  session: FastD1Client,
  ctx: { mediaUrls: readonly string[] },
  state: TState,
): Promise<void> {
  if (ctx.mediaUrls.length === 0 || contributors.length === 0) return;
  await Promise.all(
    contributors.map(async (plugin) => {
      if (!plugin.afterBatch) return;
      try {
        await plugin.afterBatch(session, ctx, state);
      } catch (err) {
        if (!isMissingTableOnlyError(err)) throw err;
        console.warn(
          "[fast-reader] skipping contributor afterBatch due to missing table:",
          err instanceof Error ? err.message : String(err),
        );
      }
    }),
  );
}

/**
 * Builds the `ORDER BY ...` clause for numeric entry lookups so `/post/:id`
 * prefers `e.id = ?` over a colliding numeric slug `e.slug = ?`.
 */
export function buildNumericEntryOrderSql(
  slug: string,
  id: number,
  options?: { preloadedFormat?: PostPermalinkFormat; type?: EntryType },
): { orderSql: string; bindArgs: (string | number)[] } {
  if (options?.type === "page") {
    return { orderSql: "ORDER BY (e.slug = ?) DESC", bindArgs: [slug] };
  }
  if (options?.preloadedFormat) {
    return options.preloadedFormat === "/post/:id"
      ? { orderSql: "ORDER BY (e.id = ?) DESC", bindArgs: [id] }
      : { orderSql: "ORDER BY (e.slug = ?) DESC", bindArgs: [slug] };
  }
  return {
    orderSql:
      `ORDER BY CASE WHEN EXISTS (SELECT 1 FROM site_settings WHERE key = '${BLOG_SETTING_KEYS.ENTRIES_CONFIG}' ` +
      "AND CASE WHEN json_valid(value_json) THEN json_extract(value_json, '$.postPermalinkFormat') END = '/post/:id') " +
      "THEN (e.id = ?) ELSE (e.slug = ?) END DESC",
    bindArgs: [id, slug],
  };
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

export function appendSiteBatch(session: FastD1Client, stmts: D1PreparedStatement[]): void {
  stmts.push(session.prepare(SITE_SQL));
}

export function parseSiteBatch(
  results: ReadonlyArray<D1Result<unknown>>,
  variantsByUrl?: MediaVariantsLookup,
): PublicSiteConfig {
  const site = parseSiteResult(
    (results[0]?.results ?? []) as Array<{ key: string; value_json: string }>,
  );
  if (!variantsByUrl || variantsByUrl.size === 0) {
    return site;
  }
  return {
    ...site,
    siteAvatar:
      resolveVariantUrlOrOriginal(site.siteAvatar, "xs", variantsByUrl) ?? site.siteAvatar,
    siteFavicon: site.siteFavicon
      ? (resolveVariantUrlOrOriginal(site.siteFavicon, "xs", variantsByUrl) ?? site.siteFavicon)
      : "",
  };
}

export async function fetchSiteContextFast(d1: D1Database): Promise<PublicSiteConfig> {
  const session = getReadSession(d1);
  try {
    const res = await session.prepare(SITE_SQL).all<{ key: string; value_json: string }>();
    return parseSiteResult(res.results ?? []);
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
    return DEFAULT_PUBLIC_SITE_CONFIG;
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
