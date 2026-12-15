import type { SearchHitDTO, SearchResponseDTO, SupportedLocale } from "@openrin/contracts";
import { fetchSiteContextFast } from "@openrin/core";
import { normalizeLocaleTag } from "@openrin/i18n";
import type { ServerEnv } from "../env.ts";
import { requireFeature } from "../middleware/feature.ts";
import { rateLimit } from "../middleware/rate-limit.ts";
import { Router } from "../router.ts";

export function sanitizeFtsQuery(raw: string): string {
  const cleaned = raw.replace(/["*^():+\-!@#$%&[\]{}|\\/<>?,.;='`~]/g, " ").trim();
  const rawTokens = cleaned.split(/\s+/).filter(Boolean);
  const ftsKeywords = new Set(["AND", "OR", "NOT", "NEAR"]);

  const safeTokens = rawTokens
    .filter((tok) => !ftsKeywords.has(tok.toUpperCase()))
    .slice(0, 8)
    .map((tok) => `"${tok}"*`);

  return safeTokens.join(" ");
}

function buildExcerpt(text: string, query: string, maxLen = 140): string {
  if (!text) return "";
  const idx = text.toLowerCase().indexOf(query.toLowerCase());
  if (idx < 0) {
    return text.length > maxLen ? `${text.slice(0, maxLen)}…` : text;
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
  plain_text: string;
  published_at: string | null;
}

export function createSearchRoutes() {
  const app = new Router<ServerEnv>();
  app.use("*", requireFeature("search"));

  app.get("/", rateLimit({ scope: "search:query", limit: 60, windowSec: 60 }), async (c) => {
    const rawQuery = (c.req.query("q") ?? "").trim();
    if (!rawQuery) {
      const empty: SearchResponseDTO = { query: "", items: [] };
      return c.json(empty);
    }

    const site = await fetchSiteContextFast(c.get("rawDb"));
    const locale = normalizeLocaleTag(c.req.query("locale")) ?? site.i18n.defaultLocale;
    const ftsQuery = sanitizeFtsQuery(rawQuery);

    let rows: SearchSqlRow[] = [];

    if (ftsQuery) {
      try {
        const res = await c
          .get("rawDb")
          .prepare(
            `SELECT
             e.id AS entry_id,
             e.slug AS slug,
             e.type AS type,
             tr.locale AS locale,
             tr.title AS title,
             tr.summary AS summary,
             tr.plain_text AS plain_text,
             e.published_at AS published_at
           FROM entries_fts
           INNER JOIN entries e ON e.id = CAST(entries_fts.entry_id AS INTEGER)
           INNER JOIN entry_translations tr
             ON tr.entry_id = e.id AND tr.locale = entries_fts.locale
           WHERE entries_fts MATCH ?
             AND e.status = 'published'
             AND e.listed = 1
           ORDER BY (CASE WHEN tr.locale = ? THEN 0 ELSE 1 END), bm25(entries_fts)
           LIMIT 30`,
          )
          .bind(ftsQuery, locale)
          .all<SearchSqlRow>();
        rows = res.results ?? [];
      } catch {
        rows = [];
      }
    }

    // Fallback LIKE query for single-character CJK or punctuation-heavy terms
    if (rows.length === 0) {
      const likePattern = `%${rawQuery.replace(/[%_\\]/g, "\\$&")}%`;
      const res = await c
        .get("rawDb")
        .prepare(
          `SELECT
           e.id AS entry_id,
           e.slug AS slug,
           e.type AS type,
           tr.locale AS locale,
           tr.title AS title,
           tr.summary AS summary,
           tr.plain_text AS plain_text,
           e.published_at AS published_at
         FROM entry_translations tr
         INNER JOIN entries e ON e.id = tr.entry_id
         WHERE e.status = 'published'
           AND e.listed = 1
           AND (tr.title LIKE ? ESCAPE '\\' OR tr.summary LIKE ? ESCAPE '\\' OR tr.plain_text LIKE ? ESCAPE '\\')
         ORDER BY (CASE WHEN tr.locale = ? THEN 0 ELSE 1 END), e.published_at DESC
         LIMIT 30`,
        )
        .bind(likePattern, likePattern, likePattern, locale)
        .all<SearchSqlRow>();
      rows = res.results ?? [];
    }

    // Deduplicate by entryId preserving preferred locale order
    const seen = new Set<number>();
    const items: SearchHitDTO[] = [];
    for (const row of rows) {
      if (seen.has(row.entry_id)) continue;
      seen.add(row.entry_id);
      items.push({
        entryId: row.entry_id,
        slug: row.slug,
        type: row.type,
        locale: row.locale as SupportedLocale,
        title: row.title,
        summary: row.summary,
        snippet: buildExcerpt(row.plain_text || row.summary, rawQuery),
        publishedAt: row.published_at,
      });
    }

    const payload: SearchResponseDTO = { query: rawQuery, items };
    return c.json(payload);
  });

  return app;
}
