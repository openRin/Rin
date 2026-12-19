import {
  buildEntryPath,
  DEFAULT_ENTRIES_CONFIG,
  normalizePostPermalinkFormat,
  type SearchHitDTO,
  type StoredEntriesConfig,
} from "@openrin/blog-core/contracts";
import {
  getReadSession,
  isMissingPasswordColumnError,
  isMissingTableError,
  PUBLIC_ENTRY_LISTED_SQL,
} from "@openrin/blog-core/fast-reader";
import type { SupportedLocale } from "@openrin/contracts";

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

interface RawSearchRow {
  entry_id: number;
  slug: string;
  type: SearchHitDTO["type"];
  locale: SupportedLocale;
  title: string;
  summary: string;
  snippet: string;
  published_at: string | null;
  updated_at?: string | null;
  entries_cfg_json?: string | null;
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

export async function searchEntriesFast(
  d1: D1Database,
  query: string,
  locale?: SupportedLocale,
  limit = 20,
): Promise<SearchHitDTO[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];
  const safeLimit = Math.min(Math.max(1, limit), 50);
  const session = getReadSession(d1);

  const ftsQuery = sanitizeFtsQuery(trimmed);

  const buildFtsSql = (excludeProtected: boolean) =>
    "SELECT e.id AS entry_id, e.slug, e.type, t.locale, t.title, t.summary, " +
    "snippet(entries_fts, 4, '', '', '...', 18) AS snippet, e.published_at, e.updated_at, " +
    "(SELECT value_json FROM site_settings WHERE key = 'entries.config' LIMIT 1) AS entries_cfg_json " +
    "FROM entries_fts " +
    "INNER JOIN entries e ON entries_fts.entry_id = e.id " +
    "INNER JOIN entry_translations t ON t.entry_id = e.id AND t.locale = entries_fts.locale " +
    `WHERE entries_fts MATCH ? AND ${PUBLIC_ENTRY_LISTED_SQL} ${excludeProtected ? "AND e.password_hash IS NULL " : ""}${locale ? "AND t.locale = ? " : ""}` +
    "ORDER BY bm25(entries_fts) LIMIT ?";

  if (ftsQuery) {
    try {
      const args: unknown[] = locale ? [ftsQuery, locale, safeLimit] : [ftsQuery, safeLimit];
      let res: D1Result<RawSearchRow>;
      try {
        res = await session
          .prepare(buildFtsSql(true))
          .bind(...args)
          .all<RawSearchRow>();
      } catch (err) {
        if (!isMissingPasswordColumnError(err)) throw err;
        res = await session
          .prepare(buildFtsSql(false))
          .bind(...args)
          .all<RawSearchRow>();
      }
      const ftsRows = res.results ?? [];
      const permalinkFormat = parseFormatFromRow(ftsRows[0]?.entries_cfg_json);
      return ftsRows.map((r) => ({
        entryId: r.entry_id,
        slug: r.slug,
        path: buildEntryPath(
          {
            id: r.entry_id,
            slug: r.slug,
            type: r.type,
            publishedAt: r.published_at,
            updatedAt: r.updated_at,
          },
          permalinkFormat,
        ),
        type: r.type,
        locale: r.locale,
        title: r.title,
        summary: r.summary,
        snippet: r.snippet || r.summary,
        publishedAt: r.published_at ?? null,
      }));
    } catch {
      // Fall back to LIKE search below if FTS5 query fails
    }
  }

  const pattern = escapeLikePattern(trimmed);
  const localeClause = locale ? "AND t.locale = ? " : "";
  const buildLikeSql = (excludeProtected: boolean) =>
    "SELECT e.id AS entry_id, e.slug, e.type, t.locale, t.title, t.summary, " +
    "substr(t.plain_text, 1, 160) AS snippet, e.published_at, e.updated_at, " +
    "(SELECT value_json FROM site_settings WHERE key = 'entries.config' LIMIT 1) AS entries_cfg_json " +
    "FROM entries e INNER JOIN entry_translations t ON t.entry_id = e.id " +
    `WHERE ${PUBLIC_ENTRY_LISTED_SQL} ${excludeProtected ? "AND e.password_hash IS NULL " : ""}${localeClause}` +
    "AND (t.title LIKE ? ESCAPE '\\' OR t.summary LIKE ? ESCAPE '\\' OR t.plain_text LIKE ? ESCAPE '\\') " +
    "ORDER BY e.published_at DESC LIMIT ?";
  try {
    const args: unknown[] = locale
      ? [locale, pattern, pattern, pattern, safeLimit]
      : [pattern, pattern, pattern, safeLimit];
    let res: D1Result<RawSearchRow>;
    try {
      res = await session
        .prepare(buildLikeSql(true))
        .bind(...args)
        .all<RawSearchRow>();
    } catch (err) {
      if (!isMissingPasswordColumnError(err)) throw err;
      res = await session
        .prepare(buildLikeSql(false))
        .bind(...args)
        .all<RawSearchRow>();
    }
    const likeRows = res.results ?? [];
    const permalinkFormat = parseFormatFromRow(likeRows[0]?.entries_cfg_json);
    return likeRows.map((r) => ({
      entryId: r.entry_id,
      slug: r.slug,
      path: buildEntryPath(
        {
          id: r.entry_id,
          slug: r.slug,
          type: r.type,
          publishedAt: r.published_at,
          updatedAt: r.updated_at,
        },
        permalinkFormat,
      ),
      type: r.type,
      locale: r.locale,
      title: r.title,
      summary: r.summary,
      snippet: r.snippet || r.summary,
      publishedAt: r.published_at ?? null,
    }));
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
    return [];
  }
}
