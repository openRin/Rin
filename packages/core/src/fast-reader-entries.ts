import {
  type CommentDTO,
  type CommentStatus,
  type EntryDetailDTO,
  type EntryFeatures,
  type EntryStatsDTO,
  type EntryStatus,
  type EntrySummaryDTO,
  type EntryType,
  type PublicSiteConfig,
  type RenderMode,
  rewriteResponsiveImagesInHtml,
  type SearchHitDTO,
  type SupportedLocale,
  type TagDTO,
  type TocItem,
} from "@openrin/contracts/lite";
import {
  appendSiteBatch,
  estimateReadingMinutes,
  getReadSession,
  parseSiteBatch,
  resolveVariantUrlOrOriginal,
  runBatchWithMediaVariants,
  safeJson,
} from "./fast-reader-shared.ts";
import { estimateHllCount } from "./hll.ts";
import { DEFAULT_PUBLIC_SITE_CONFIG } from "./settings.ts";

interface RawEntryListRow {
  id: number;
  slug: string;
  type: string;
  status: string;
  pinned: number | boolean;
  listed: number | boolean;
  cover_image: string | null;
  published_at: string | null;
  updated_at: string;
  author_id: number;
  username: string | null;
  display_name: string | null;
  avatar_url: string | null;
}

export const SQL_NOW_UTC = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";
export const PUBLIC_ENTRY_VIEWABLE_SQL = `e.status = 'published' AND (e.published_at IS NULL OR e.published_at <= ${SQL_NOW_UTC})`;
export const PUBLIC_ENTRY_LISTED_SQL = `${PUBLIC_ENTRY_VIEWABLE_SQL} AND e.listed = 1`;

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

interface RawEntryLightTrRow {
  entry_id: number;
  locale: string;
  title: string;
  summary: string;
  ai_summary: string | null;
  plain_text: string;
  rendered_html?: string;
}

interface RawEntryTagJoinRow {
  entry_id: number;
  tag_id: number;
  slug: string;
  name: string;
}

export async function fetchPublishedEntriesBatchFast(
  d1: D1Database,
  options?: {
    type?: EntryType;
    tagSlug?: string;
    preloadedSite?: PublicSiteConfig;
    includeHtml?: boolean;
  },
): Promise<{
  site: PublicSiteConfig;
  tag: TagDTO | null;
  htmlByEntryLocale?: Map<string, string>;
  mapEntries: (
    locale: SupportedLocale,
    pagination?: { limit?: number; offset?: number },
  ) => { items: EntrySummaryDTO[]; total: number };
  buildTagCounts: (locale: SupportedLocale) => TagDTO[];
}> {
  const type: EntryType = options?.type ?? "post";
  const tagSlug = options?.tagSlug?.trim() || undefined;
  const preloadedSite = options?.preloadedSite;
  const includeHtml = Boolean(options?.includeHtml);
  const session = getReadSession(d1);

  const trCols = includeHtml
    ? "t.entry_id, t.locale, t.title, t.summary, t.ai_summary, t.plain_text, t.rendered_html"
    : "t.entry_id, t.locale, t.title, t.summary, t.ai_summary, t.plain_text";

  const stmts: D1PreparedStatement[] = [];
  if (!preloadedSite) appendSiteBatch(session, stmts);
  stmts.push(
    session
      .prepare(
        `SELECT e.id, e.slug, e.type, e.status, e.pinned, e.listed, e.cover_image, e.published_at, e.updated_at, e.author_id, u.username, u.display_name, u.avatar_url FROM entries e LEFT JOIN users u ON e.author_id = u.id WHERE e.type = ? AND ${PUBLIC_ENTRY_LISTED_SQL} ORDER BY e.pinned DESC, e.published_at DESC, e.id DESC`,
      )
      .bind(type),
    session
      .prepare(
        `SELECT ${trCols} FROM entry_translations t INNER JOIN entries e ON t.entry_id = e.id WHERE e.type = ? AND ${PUBLIC_ENTRY_LISTED_SQL} ORDER BY t.sort_order ASC, t.id ASC`,
      )
      .bind(type),
    session
      .prepare(
        `SELECT et.entry_id, tg.id AS tag_id, tg.slug, tg.name FROM entry_tags et INNER JOIN tags tg ON et.tag_id = tg.id INNER JOIN entries e ON et.entry_id = e.id WHERE e.type = ? AND ${PUBLIC_ENTRY_LISTED_SQL}`,
      )
      .bind(type),
  );
  if (tagSlug) {
    stmts.push(
      session
        .prepare(
          `SELECT t.id, t.slug, t.name FROM tags t WHERE t.slug = ? AND EXISTS (SELECT 1 FROM entry_tags et INNER JOIN entries e ON e.id = et.entry_id WHERE et.tag_id = t.id AND e.type = ? AND ${PUBLIC_ENTRY_LISTED_SQL}) LIMIT 1`,
        )
        .bind(tagSlug, type),
    );
  }

  try {
    const { results, variantsByUrl } = await runBatchWithMediaVariants(session, stmts);
    const idx = preloadedSite ? 0 : 2;
    const site = preloadedSite ?? parseSiteBatch(results, variantsByUrl);
    const entryRows = (results[idx]?.results ?? []) as RawEntryListRow[];
    const trRows = (results[idx + 1]?.results ?? []) as RawEntryLightTrRow[];
    const tagJoinRows = (results[idx + 2]?.results ?? []) as RawEntryTagJoinRow[];
    const matchedTagRow = tagSlug
      ? ((results[idx + 3]?.results?.[0] ?? null) as {
          id: number;
          slug: string;
          name: string;
        } | null)
      : null;

    const htmlByEntryLocale = includeHtml ? new Map<string, string>() : undefined;
    const trByEntry = new Map<number, RawEntryLightTrRow[]>();
    for (const tr of trRows) {
      const list = trByEntry.get(tr.entry_id) ?? [];
      list.push(tr);
      trByEntry.set(tr.entry_id, list);
      if (htmlByEntryLocale) {
        htmlByEntryLocale.set(`${tr.entry_id}:${tr.locale}`, tr.rendered_html ?? "");
      }
    }

    const tagsByEntry = new Map<number, TagDTO[]>();
    for (const row of tagJoinRows) {
      const list = tagsByEntry.get(row.entry_id) ?? [];
      list.push({ id: row.tag_id, slug: row.slug, name: row.name });
      tagsByEntry.set(row.entry_id, list);
    }

    const mapForLocale = (locale: SupportedLocale): EntrySummaryDTO[] => {
      const defaultLocale = site.i18n.defaultLocale;
      const hideUntranslated = !site.i18n.showUntranslatedInList && locale !== defaultLocale;
      const mapped: EntrySummaryDTO[] = [];

      for (const entry of entryRows) {
        const entryTagList = tagsByEntry.get(entry.id) ?? [];
        if (tagSlug && !entryTagList.some((tg) => tg.slug === tagSlug)) {
          continue;
        }
        const list = trByEntry.get(entry.id) ?? [];
        if (list.length === 0) continue;

        const exact = list.find((t) => t.locale === locale);
        if (hideUntranslated && !exact) continue;
        const chosen = exact ?? list[0];
        if (!chosen) continue;

        mapped.push({
          id: entry.id,
          slug: entry.slug,
          type: entry.type as EntryType,
          status: entry.status as EntryStatus,
          pinned: Boolean(entry.pinned),
          listed: Boolean(entry.listed),
          coverImage: resolveVariantUrlOrOriginal(entry.cover_image, "md", variantsByUrl),
          publishedAt: entry.published_at ?? null,
          updatedAt: entry.updated_at,
          author: {
            id: entry.author_id,
            username: entry.username ?? "unknown",
            displayName: entry.display_name ?? "Unknown",
            avatarUrl: resolveVariantUrlOrOriginal(entry.avatar_url, "xs", variantsByUrl),
          },
          tags: entryTagList,
          locale: chosen.locale as SupportedLocale,
          requestedLocale: locale,
          isFallbackLocale: chosen.locale !== locale,
          availableLocales: list.map((t) => t.locale as SupportedLocale),
          title: chosen.title,
          summary: chosen.summary,
          aiSummary: chosen.ai_summary ?? null,
          readingTimeMinutes: estimateReadingMinutes(chosen.plain_text ?? ""),
        });
      }
      return mapped;
    };

    return {
      site,
      tag: matchedTagRow,
      ...(htmlByEntryLocale ? { htmlByEntryLocale } : {}),
      mapEntries(locale, pagination) {
        const all = mapForLocale(locale);
        const limit = pagination?.limit ?? site.pageSize;
        const offset = pagination?.offset ?? 0;
        return {
          items: all.slice(offset, offset + limit),
          total: all.length,
        };
      },
      buildTagCounts(locale) {
        const all = mapForLocale(locale);
        const counts = new Map<number, TagDTO>();
        for (const item of all) {
          for (const tag of item.tags) {
            const prev = counts.get(tag.id);
            if (prev) {
              prev.count = (prev.count ?? 0) + 1;
            } else {
              counts.set(tag.id, { ...tag, count: 1 });
            }
          }
        }
        return [...counts.values()].sort((a, b) => (b.count ?? 0) - (a.count ?? 0));
      },
    };
  } catch {
    return {
      site: preloadedSite ?? DEFAULT_PUBLIC_SITE_CONFIG,
      tag: null,
      mapEntries: () => ({ items: [], total: 0 }),
      buildTagCounts: () => [],
    };
  }
}

interface RawEntryDetailTrRow extends RawEntryLightTrRow {
  content_md: string;
  rendered_html: string;
  toc_json: string;
  features_json: string;
  render_version: number;
  render_mode: string;
}

interface RawCommentRow {
  id: number;
  entry_id: number;
  parent_id: number | null;
  guest_name: string;
  guest_website: string;
  user_id: number | null;
  content: string;
  status: string;
  created_at: string;
  user_display_name: string | null;
  user_avatar: string | null;
}

const DEFAULT_FEATURES: EntryFeatures = {
  hasCode: false,
  hasMath: false,
  hasMermaid: false,
  hasImages: false,
};

function repairLegacyCalloutSvg(html: string): string {
  if (!html.includes("rin-callout-title") || !html.includes("<svg")) {
    return html;
  }
  return html.replace(
    /(<div class="rin-callout-title"><svg\b[^>]*>)([\s\S]*?)(<\/svg>)/g,
    (fullMatch, openSvg: string, inner: string, closeSvg: string) => {
      if (inner.includes("</path>") || inner.includes("</circle>")) {
        return fullMatch;
      }
      const fixedOpen = openSvg.replace(/\bviewbox=/g, "viewBox=");
      const fixedInner = inner.replace(/<(path|circle)\b([^>]*?)(?<!\/)>/g, "<$1$2 />");
      return `${fixedOpen}${fixedInner}${closeSvg}`;
    },
  );
}

export async function fetchEntryPageFast(
  d1: D1Database,
  slug: string,
  preloadedSite?: PublicSiteConfig,
  options?: { type?: "post" | "page" },
): Promise<{
  site: PublicSiteConfig;
  buildEntry: (
    locale: SupportedLocale,
  ) => { entry: EntryDetailDTO; stats: EntryStatsDTO; comments: CommentDTO[] } | null;
}> {
  const session = getReadSession(d1);
  const numericId = /^[1-9]\d*$/.test(slug) ? Number(slug) : null;
  const isNumericLookup = numericId !== null && Number.isSafeInteger(numericId);
  const typeClause = options?.type ? " AND e.type = ?" : "";
  const subQuery = isNumericLookup
    ? `(SELECT e.id FROM entries e WHERE (e.slug = ? OR e.id = ?) AND ${PUBLIC_ENTRY_VIEWABLE_SQL}${typeClause} ORDER BY CASE WHEN e.slug = ? THEN 0 ELSE 1 END LIMIT 1)`
    : `(SELECT e.id FROM entries e WHERE e.slug = ? AND ${PUBLIC_ENTRY_VIEWABLE_SQL}${typeClause} LIMIT 1)`;
  const bindArgs: (string | number)[] = isNumericLookup
    ? options?.type
      ? [slug, numericId, options.type, slug]
      : [slug, numericId, slug]
    : options?.type
      ? [slug, options.type]
      : [slug];

  const stmts: D1PreparedStatement[] = [];
  if (!preloadedSite) appendSiteBatch(session, stmts);
  stmts.push(
    session
      .prepare(
        isNumericLookup
          ? `SELECT e.id, e.slug, e.type, e.status, e.pinned, e.listed, e.cover_image, e.published_at, e.updated_at, e.author_id, u.username, u.display_name, u.avatar_url FROM entries e LEFT JOIN users u ON e.author_id = u.id WHERE (e.slug = ? OR e.id = ?) AND ${PUBLIC_ENTRY_VIEWABLE_SQL}${typeClause} ORDER BY CASE WHEN e.slug = ? THEN 0 ELSE 1 END LIMIT 1`
          : `SELECT e.id, e.slug, e.type, e.status, e.pinned, e.listed, e.cover_image, e.published_at, e.updated_at, e.author_id, u.username, u.display_name, u.avatar_url FROM entries e LEFT JOIN users u ON e.author_id = u.id WHERE e.slug = ? AND ${PUBLIC_ENTRY_VIEWABLE_SQL}${typeClause} LIMIT 1`,
      )
      .bind(...bindArgs),
    session
      .prepare(
        `SELECT entry_id, locale, title, summary, ai_summary, content_md, rendered_html, toc_json, features_json, render_version, render_mode, plain_text FROM entry_translations WHERE entry_id = ${subQuery} ORDER BY sort_order ASC, id ASC`,
      )
      .bind(...bindArgs),
    session
      .prepare(
        `SELECT tg.id AS tag_id, tg.slug, tg.name FROM entry_tags et INNER JOIN tags tg ON et.tag_id = tg.id WHERE et.entry_id = ${subQuery}`,
      )
      .bind(...bindArgs),
    session
      .prepare(
        `SELECT entry_id, pv, hll_data FROM entry_stats WHERE entry_id = ${subQuery} LIMIT 1`,
      )
      .bind(...bindArgs),
    session
      .prepare(
        `SELECT c.id, c.entry_id, c.parent_id, c.guest_name, c.guest_website, c.user_id, c.content, c.status, c.created_at, u.display_name AS user_display_name, u.avatar_url AS user_avatar FROM comments c LEFT JOIN users u ON c.user_id = u.id WHERE c.entry_id = ${subQuery} AND c.status = 'approved' ORDER BY c.created_at ASC, c.id ASC`,
      )
      .bind(...bindArgs),
  );

  try {
    const { results, variantsByUrl } = await runBatchWithMediaVariants(session, stmts);
    const idx = preloadedSite ? 0 : 2;
    const site = preloadedSite ?? parseSiteBatch(results, variantsByUrl);
    const entryRow = (results[idx]?.results?.[0] ?? null) as RawEntryListRow | null;
    const trRows = (results[idx + 1]?.results ?? []) as RawEntryDetailTrRow[];
    const tagRows = (results[idx + 2]?.results ?? []) as Array<{
      tag_id: number;
      slug: string;
      name: string;
    }>;
    const statsRow = (results[idx + 3]?.results?.[0] ?? null) as {
      entry_id: number;
      pv: number;
      hll_data: string;
    } | null;
    const commentRows = (results[idx + 4]?.results ?? []) as RawCommentRow[];

    return {
      site,
      buildEntry(locale) {
        if (!entryRow || trRows.length === 0) return null;
        const chosen = trRows.find((t) => t.locale === locale) ?? trRows[0];
        if (!chosen) return null;

        const entry: EntryDetailDTO = {
          id: entryRow.id,
          slug: entryRow.slug,
          type: entryRow.type as EntryType,
          status: entryRow.status as EntryStatus,
          pinned: Boolean(entryRow.pinned),
          listed: Boolean(entryRow.listed),
          coverImage: resolveVariantUrlOrOriginal(entryRow.cover_image, "lg", variantsByUrl),
          publishedAt: entryRow.published_at ?? null,
          updatedAt: entryRow.updated_at,
          author: {
            id: entryRow.author_id,
            username: entryRow.username ?? "unknown",
            displayName: entryRow.display_name ?? "Unknown",
            avatarUrl: resolveVariantUrlOrOriginal(entryRow.avatar_url, "xs", variantsByUrl),
          },
          tags: tagRows.map((tg) => ({ id: tg.tag_id, slug: tg.slug, name: tg.name })),
          locale: chosen.locale as SupportedLocale,
          requestedLocale: locale,
          isFallbackLocale: chosen.locale !== locale,
          availableLocales: trRows.map((t) => t.locale as SupportedLocale),
          title: chosen.title,
          summary: chosen.summary,
          aiSummary: chosen.ai_summary ?? null,
          readingTimeMinutes: estimateReadingMinutes(chosen.plain_text ?? ""),
          contentMd: chosen.content_md,
          renderedHtml: rewriteResponsiveImagesInHtml(
            repairLegacyCalloutSvg(chosen.rendered_html),
            "lg",
            variantsByUrl,
          ),
          toc: safeJson<TocItem[]>(chosen.toc_json, []),
          features: safeJson<EntryFeatures>(chosen.features_json, DEFAULT_FEATURES),
          renderVersion: Number(chosen.render_version ?? 1),
          renderMode: chosen.render_mode as RenderMode,
        };

        const stats: EntryStatsDTO = statsRow
          ? {
              entryId: entryRow.id,
              pv: Number(statsRow.pv ?? 0),
              uv: estimateHllCount(statsRow.hll_data ?? ""),
            }
          : { entryId: entryRow.id, pv: 0, uv: 0 };

        const comments: CommentDTO[] = commentRows.map((r) => ({
          id: r.id,
          entryId: r.entry_id,
          parentId: r.parent_id ?? null,
          authorName: r.user_display_name ?? (r.guest_name || "Guest"),
          authorAvatar: resolveVariantUrlOrOriginal(r.user_avatar, "xs", variantsByUrl),
          authorWebsite: r.guest_website || null,
          isRegisteredUser: Boolean(r.user_id),
          content: r.content,
          status: r.status as CommentStatus,
          createdAt: r.created_at,
        }));

        return { entry, stats, comments };
      },
    };
  } catch {
    return {
      site: preloadedSite ?? DEFAULT_PUBLIC_SITE_CONFIG,
      buildEntry: () => null,
    };
  }
}

interface RawSearchRow {
  entry_id: number;
  slug: string;
  type: EntryType;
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
  } catch {
    return [];
  }
}
