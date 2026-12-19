import {
  BLOG_SETTING_KEYS,
  buildEntryPath,
  DEFAULT_ENTRIES_CONFIG,
  normalizePostPermalinkFormat,
  type SearchHitDTO,
  type StoredEntriesConfig,
} from "@openrin/blog-core/contracts";
import {
  getReadSession,
  PUBLIC_ENTRY_LISTED_SQL,
  SETTING_KEYS,
} from "@openrin/blog-core/fast-reader";
import type { SupportedLocale } from "@openrin/contracts";

export const MAX_SEARCH_QUERY_LENGTH = 128;
const FTS_UNSAFE_RE = /["'*():+\-!@#$%&[\]{}|\\/<>?,.;='`~^]/g;
const FTS_KEYWORDS = new Set(["AND", "OR", "NOT", "NEAR"]);

export function sanitizeFtsQuery(raw: string): string {
  const cleaned = raw.replace(FTS_UNSAFE_RE, " ").trim();
  const tokens = cleaned
    .split(/\s+/)
    .filter((tok) => tok.length > 0 && !FTS_KEYWORDS.has(tok.toUpperCase()))
    .slice(0, 8)
    .map((tok) => `"${tok}"*`);
  return tokens.join(" ");
}

export function escapeLikePattern(raw: string): string {
  return `%${raw.replace(/[%_\\]/g, "\\$&")}%`;
}

export interface SearchEntriesOptions {
  /**
   * When true, rank `locale` (or site defaultLocale) first instead of strictly
   * filtering to `locale`, and deduplicate hits by `entryId`.
   */
  preferLocale?: boolean;
  /** Optional raw SQL LIMIT override (clamped to 1..200) for pagination lookahead. */
  sqlLimit?: number;
}

interface RawSearchRow {
  entry_id: number;
  slug: string;
  type: SearchHitDTO["type"];
  locale: SupportedLocale;
  title: string;
  summary: string;
  snippet_text: string;
  plain_prefix?: string;
  published_at: string | null;
  updated_at?: string | null;
  entries_cfg_json?: string | null;
}

function isFtsUnavailableOrSyntaxError(err: unknown): boolean {
  return (
    err instanceof Error &&
    /(?:no such table:\s*entries_fts|no such module:\s*fts5|fts5:|syntax error|unterminated string)/i.test(
      err.message,
    )
  );
}

function isMissingSearchTableError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /no such table:\s*(?:entries|entry_translations)\b/i.test(msg);
}

function buildExcerpt(text: string, lowerQuery: string, maxLen = 140): string {
  if (!text || text.length <= maxLen) return text;
  const idx = text.toLowerCase().indexOf(lowerQuery);
  if (idx < 0) {
    return `${text.slice(0, maxLen)}…`;
  }
  const start = Math.max(0, idx - 32);
  const end = Math.min(text.length, idx + maxLen - 32);
  const slice = text.slice(start, end);
  return `${start > 0 ? "…" : ""}${slice}${end < text.length ? "…" : ""}`;
}

function parseFormatFromRow(raw?: string | null) {
  if (!raw) return DEFAULT_ENTRIES_CONFIG.postPermalinkFormat;
  try {
    return normalizePostPermalinkFormat(
      (JSON.parse(raw) as Partial<StoredEntriesConfig>).postPermalinkFormat,
    );
  } catch {
    return DEFAULT_ENTRIES_CONFIG.postPermalinkFormat;
  }
}

function mapSearchRows(
  rows: readonly RawSearchRow[],
  rawQuery: string,
  deduplicate: boolean,
): SearchHitDTO[] {
  const permalinkFormat = parseFormatFromRow(rows[0]?.entries_cfg_json);
  const lowerQuery = rawQuery.toLowerCase();
  const seen = deduplicate ? new Set<number>() : null;
  const items: SearchHitDTO[] = [];
  for (const row of rows) {
    if (seen) {
      if (seen.has(row.entry_id)) continue;
      seen.add(row.entry_id);
    }
    const trimmedSnippet = row.snippet_text?.trim() ?? "";
    items.push({
      entryId: row.entry_id,
      slug: row.slug,
      path: buildEntryPath(
        {
          id: row.entry_id,
          slug: row.slug,
          type: row.type,
          publishedAt: row.published_at,
          updatedAt: row.updated_at,
        },
        permalinkFormat,
      ),
      type: row.type,
      locale: row.locale,
      title: row.title,
      summary: row.summary,
      snippet: trimmedSnippet.includes("…")
        ? trimmedSnippet
        : buildExcerpt(trimmedSnippet || row.plain_prefix || row.summary, lowerQuery),
      publishedAt: row.published_at ?? null,
    });
  }
  return items;
}

export async function searchEntriesFast(
  d1: D1Database,
  query: string,
  locale?: SupportedLocale,
  limit = 20,
  options?: SearchEntriesOptions,
): Promise<SearchHitDTO[]> {
  const trimmed = query.trim().slice(0, MAX_SEARCH_QUERY_LENGTH);
  if (!trimmed) return [];
  const safeLimit = options?.sqlLimit
    ? Math.min(Math.max(1, Math.trunc(options.sqlLimit)), 200)
    : Math.min(Math.max(1, limit), 50);
  const preferLocale = Boolean(options?.preferLocale);
  const session = getReadSession(d1);

  const cteParts: string[] = [];
  const cteBind: unknown[] = [];
  if (preferLocale) {
    cteParts.push(
      locale
        ? "pref AS (SELECT ? AS loc)"
        : "pref AS (SELECT COALESCE(json_extract((SELECT value_json FROM site_settings WHERE key = ? LIMIT 1), '$.defaultLocale'), 'zh-CN') AS loc)",
    );
    cteBind.push(locale ?? SETTING_KEYS.I18N_CONFIG);
  }
  cteParts.push("entries_cfg AS (SELECT value_json FROM site_settings WHERE key = ? LIMIT 1)");
  cteBind.push(BLOG_SETTING_KEYS.ENTRIES_CONFIG);
  const cteSql = `WITH ${cteParts.join(", ")} `;
  const prefJoin = preferLocale ? "CROSS JOIN pref " : "";
  const cfgJoin = "LEFT JOIN entries_cfg ON 1=1 ";
  const strictLocaleClause = !preferLocale && locale ? "AND tr.locale = ? " : "";

  const ftsQuery = sanitizeFtsQuery(trimmed);
  if (ftsQuery) {
    const ftsOrder = preferLocale
      ? "ORDER BY (CASE WHEN tr.locale = pref.loc THEN 0 ELSE 1 END), bm25(entries_fts) "
      : "ORDER BY bm25(entries_fts) ";
    const ftsSql =
      `${cteSql}` +
      "SELECT e.id AS entry_id, e.slug, e.type, tr.locale, tr.title, tr.summary, " +
      "snippet(entries_fts, 4, '', '', '…', 24) AS snippet_text, " +
      "substr(tr.plain_text, 1, 200) AS plain_prefix, e.published_at, e.updated_at, " +
      "entries_cfg.value_json AS entries_cfg_json " +
      "FROM entries_fts " +
      `${prefJoin}${cfgJoin}` +
      "INNER JOIN entries e ON e.id = CAST(entries_fts.entry_id AS INTEGER) " +
      "INNER JOIN entry_translations tr ON tr.entry_id = e.id AND tr.locale = entries_fts.locale " +
      `WHERE entries_fts MATCH ? AND ${PUBLIC_ENTRY_LISTED_SQL} AND e.password_hash IS NULL ${strictLocaleClause}` +
      `${ftsOrder}LIMIT ?`;
    const ftsArgs: unknown[] = [
      ...cteBind,
      ftsQuery,
      ...(!preferLocale && locale ? [locale] : []),
      safeLimit,
    ];
    try {
      const res = await session
        .prepare(ftsSql)
        .bind(...ftsArgs)
        .all<RawSearchRow>();
      const ftsRows = res.results ?? [];
      if (ftsRows.length > 0) {
        return mapSearchRows(ftsRows, trimmed, preferLocale);
      }
    } catch (err) {
      if (!isFtsUnavailableOrSyntaxError(err)) throw err;
      // Fall back to LIKE search below only for FTS5 syntax/availability errors.
    }
  }

  const pattern = escapeLikePattern(trimmed);
  const likeOrder = preferLocale
    ? "ORDER BY (CASE WHEN tr.locale = pref.loc THEN 0 ELSE 1 END), e.published_at DESC "
    : "ORDER BY e.published_at DESC ";
  const likeSql =
    `${cteSql}` +
    "SELECT e.id AS entry_id, e.slug, e.type, tr.locale, tr.title, tr.summary, " +
    "CASE WHEN instr(lower(tr.plain_text), lower(?)) > 0 " +
    "THEN substr(tr.plain_text, max(1, instr(lower(tr.plain_text), lower(?)) - 40), 220) " +
    "ELSE substr(tr.plain_text, 1, 200) END AS snippet_text, " +
    "e.published_at, e.updated_at, " +
    "entries_cfg.value_json AS entries_cfg_json " +
    "FROM entries e " +
    `${prefJoin}${cfgJoin}` +
    "INNER JOIN entry_translations tr ON tr.entry_id = e.id " +
    `WHERE ${PUBLIC_ENTRY_LISTED_SQL} AND e.password_hash IS NULL ${strictLocaleClause}` +
    "AND (tr.title LIKE ? ESCAPE '\\' OR tr.summary LIKE ? ESCAPE '\\' OR tr.plain_text LIKE ? ESCAPE '\\') " +
    `${likeOrder}LIMIT ?`;
  const likeArgs: unknown[] = [
    ...cteBind,
    trimmed,
    trimmed,
    ...(!preferLocale && locale ? [locale] : []),
    pattern,
    pattern,
    pattern,
    safeLimit,
  ];
  try {
    const res = await session
      .prepare(likeSql)
      .bind(...likeArgs)
      .all<RawSearchRow>();
    return mapSearchRows(res.results ?? [], trimmed, preferLocale);
  } catch (err) {
    if (!isMissingSearchTableError(err)) throw err;
    return [];
  }
}
