import { isMissingPasswordColumnError, PUBLIC_ENTRY_LISTED_SQL } from "@openrin/blog-core";
import {
  buildEntryPath,
  DEFAULT_ENTRIES_CONFIG,
  normalizePostPermalinkFormat,
  type SearchHitDTO,
  type SearchResponseDTO,
  type StoredEntriesConfig,
} from "@openrin/blog-core/contracts";
import type { SupportedLocale } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import { normalizeLocaleTag } from "@openrin/i18n/routing";
import type { ServerEnv } from "@openrin/server";
import { rateLimit } from "@openrin/server/rate-limit";
import { parseOptionalPagination } from "@openrin/server/utils";
import { escapeLikePattern, sanitizeFtsQuery } from "./fast-search.ts";

export { sanitizeFtsQuery };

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

interface SearchSqlRow {
  entry_id: number;
  slug: string;
  type: "post" | "page";
  locale: string;
  title: string;
  summary: string;
  snippet_text: string;
  plain_prefix?: string;
  published_at: string | null;
  updated_at?: string | null;
  entries_cfg_json?: string | null;
}

export function createSearchRoutes() {
  const app = new Router<ServerEnv>();

  app.get("/", rateLimit({ scope: "search:query", limit: 60, windowSec: 60 }), async (c) => {
    const rawQuery = (c.req.query("q") ?? "").trim();
    if (!rawQuery) {
      const empty: SearchResponseDTO = { query: "", items: [], total: 0 };
      return c.json(empty);
    }

    const pagination = parseOptionalPagination(c, { defaultLimit: 20, maxLimit: 50 });
    const sqlLimit = pagination
      ? Math.min(200, Math.max(30, (pagination.offset + pagination.limit) * 3))
      : 30;

    const rawDb = c.get("rawDb");
    const explicitLocale = normalizeLocaleTag(c.req.query("locale"));
    const localeExpr = explicitLocale
      ? "?"
      : "COALESCE(json_extract((SELECT value_json FROM site_settings WHERE key = 'i18n.config' LIMIT 1), '$.defaultLocale'), 'zh-CN')";
    const localeBind: unknown[] = explicitLocale ? [explicitLocale] : [];

    const ftsQuery = sanitizeFtsQuery(rawQuery);
    const buildLikeSql = (excludeProtected: boolean) => `WITH pref AS (SELECT ${localeExpr} AS loc)
           SELECT
             e.id AS entry_id,
             e.slug AS slug,
             e.type AS type,
             tr.locale AS locale,
             tr.title AS title,
             tr.summary AS summary,
             CASE
               WHEN instr(lower(tr.plain_text), lower(?)) > 0
               THEN substr(tr.plain_text, max(1, instr(lower(tr.plain_text), lower(?)) - 40), 220)
               ELSE substr(tr.plain_text, 1, 200)
             END AS snippet_text,
             e.published_at AS published_at,
             e.updated_at AS updated_at,
             (SELECT value_json FROM site_settings WHERE key = 'entries.config' LIMIT 1) AS entries_cfg_json
           FROM entry_translations tr
           CROSS JOIN pref
           INNER JOIN entries e ON e.id = tr.entry_id
           WHERE ${PUBLIC_ENTRY_LISTED_SQL}
             ${excludeProtected ? "AND e.password_hash IS NULL" : ""}
             AND (tr.title LIKE ? ESCAPE '\\' OR tr.summary LIKE ? ESCAPE '\\' OR tr.plain_text LIKE ? ESCAPE '\\')
           ORDER BY (CASE WHEN tr.locale = pref.loc THEN 0 ELSE 1 END), e.published_at DESC
           LIMIT ?`;
    const runLikeFallback = async (): Promise<SearchSqlRow[]> => {
      const likePattern = escapeLikePattern(rawQuery);
      const bindArgs = [
        ...localeBind,
        rawQuery,
        rawQuery,
        likePattern,
        likePattern,
        likePattern,
        sqlLimit,
      ];
      try {
        const likeRes = await rawDb
          .prepare(buildLikeSql(true))
          .bind(...bindArgs)
          .all<SearchSqlRow>();
        return likeRes.results ?? [];
      } catch (err) {
        if (!isMissingPasswordColumnError(err)) throw err;
        const likeRes = await rawDb
          .prepare(buildLikeSql(false))
          .bind(...bindArgs)
          .all<SearchSqlRow>();
        return likeRes.results ?? [];
      }
    };

    let rows: SearchSqlRow[] = [];

    if (ftsQuery) {
      const buildFtsSql = (excludeProtected: boolean) => `WITH pref AS (SELECT ${localeExpr} AS loc)
           SELECT
             e.id AS entry_id,
             e.slug AS slug,
             e.type AS type,
             tr.locale AS locale,
             tr.title AS title,
             tr.summary AS summary,
             snippet(entries_fts, 4, '', '', '…', 24) AS snippet_text,
             substr(tr.plain_text, 1, 200) AS plain_prefix,
             e.published_at AS published_at,
             e.updated_at AS updated_at,
             (SELECT value_json FROM site_settings WHERE key = 'entries.config' LIMIT 1) AS entries_cfg_json
           FROM entries_fts
           CROSS JOIN pref
           INNER JOIN entries e ON e.id = CAST(entries_fts.entry_id AS INTEGER)
           INNER JOIN entry_translations tr
             ON tr.entry_id = e.id AND tr.locale = entries_fts.locale
           WHERE entries_fts MATCH ?
             AND ${PUBLIC_ENTRY_LISTED_SQL}
             ${excludeProtected ? "AND e.password_hash IS NULL" : ""}
           ORDER BY (CASE WHEN tr.locale = pref.loc THEN 0 ELSE 1 END), bm25(entries_fts)
           LIMIT ?`;
      try {
        let ftsRes: D1Result<SearchSqlRow>;
        try {
          ftsRes = await rawDb
            .prepare(buildFtsSql(true))
            .bind(...localeBind, ftsQuery, sqlLimit)
            .all<SearchSqlRow>();
        } catch (err) {
          if (!isMissingPasswordColumnError(err)) throw err;
          ftsRes = await rawDb
            .prepare(buildFtsSql(false))
            .bind(...localeBind, ftsQuery, sqlLimit)
            .all<SearchSqlRow>();
        }
        const ftsRows = ftsRes.results ?? [];
        rows = ftsRows.length > 0 ? ftsRows : await runLikeFallback();
      } catch {
        rows = await runLikeFallback();
      }
    } else {
      rows = await runLikeFallback();
    }

    const rawEntriesCfg = rows[0]?.entries_cfg_json;
    let parsedEntriesCfg: Partial<StoredEntriesConfig> = DEFAULT_ENTRIES_CONFIG;
    if (rawEntriesCfg) {
      try {
        parsedEntriesCfg = JSON.parse(rawEntriesCfg) as Partial<StoredEntriesConfig>;
      } catch {
        parsedEntriesCfg = DEFAULT_ENTRIES_CONFIG;
      }
    }
    const permalinkFormat = normalizePostPermalinkFormat(parsedEntriesCfg.postPermalinkFormat);

    // Deduplicate by entryId preserving preferred locale order
    const lowerQuery = rawQuery.toLowerCase();
    const seen = new Set<number>();
    const allItems: SearchHitDTO[] = [];
    for (const row of rows) {
      if (seen.has(row.entry_id)) continue;
      seen.add(row.entry_id);
      const trimmedSnippet = row.snippet_text?.trim() ?? "";
      allItems.push({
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
        locale: row.locale as SupportedLocale,
        title: row.title,
        summary: row.summary,
        snippet: trimmedSnippet.includes("…")
          ? trimmedSnippet
          : buildExcerpt(trimmedSnippet || row.plain_prefix || row.summary, lowerQuery),
        publishedAt: row.published_at,
      });
    }

    const total = allItems.length;
    const items = pagination
      ? allItems.slice(pagination.offset, pagination.offset + pagination.limit)
      : allItems;

    const payload: SearchResponseDTO = { query: rawQuery, items, total };
    return c.json(payload);
  });

  return app;
}
