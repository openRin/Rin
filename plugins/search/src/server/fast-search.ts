import type { SearchHitDTO } from "@openrin/blog-core/contracts";
import {
  getReadSession,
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

  if (ftsQuery) {
    const localeFilter = locale ? "AND t.locale = ? " : "";
    const sql =
      "SELECT e.id AS entry_id, e.slug, e.type, t.locale, t.title, t.summary, " +
      "snippet(entries_fts, 4, '', '', '...', 18) AS snippet, e.published_at " +
      "FROM entries_fts " +
      "INNER JOIN entries e ON entries_fts.entry_id = e.id " +
      "INNER JOIN entry_translations t ON t.entry_id = e.id AND t.locale = entries_fts.locale " +
      `WHERE entries_fts MATCH ? AND ${PUBLIC_ENTRY_LISTED_SQL} ${localeFilter}` +
      "ORDER BY bm25(entries_fts) LIMIT ?";

    try {
      const args: unknown[] = locale ? [ftsQuery, locale, safeLimit] : [ftsQuery, safeLimit];
      const res = await session
        .prepare(sql)
        .bind(...args)
        .all<RawSearchRow>();
      return (res.results ?? []).map((r) => ({
        entryId: r.entry_id,
        slug: r.slug,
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
  const likeSql =
    "SELECT e.id AS entry_id, e.slug, e.type, t.locale, t.title, t.summary, " +
    "substr(t.plain_text, 1, 160) AS snippet, e.published_at " +
    "FROM entries e INNER JOIN entry_translations t ON t.entry_id = e.id " +
    `WHERE ${PUBLIC_ENTRY_LISTED_SQL} ${localeClause}` +
    "AND (t.title LIKE ? ESCAPE '\\' OR t.summary LIKE ? ESCAPE '\\' OR t.plain_text LIKE ? ESCAPE '\\') " +
    "ORDER BY e.published_at DESC LIMIT ?";
  try {
    const args: unknown[] = locale
      ? [locale, pattern, pattern, pattern, safeLimit]
      : [pattern, pattern, pattern, safeLimit];
    const res = await session
      .prepare(likeSql)
      .bind(...args)
      .all<RawSearchRow>();
    return (res.results ?? []).map((r) => ({
      entryId: r.entry_id,
      slug: r.slug,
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
