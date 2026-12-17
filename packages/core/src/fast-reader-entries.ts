import type {
  CommentDTO,
  EntryDetailDTO,
  EntryFeatures,
  EntryStatsDTO,
  EntryStatus,
  EntrySummaryDTO,
  EntryType,
  MediaVariantDTO,
  MediaVariantsLookup,
  PublicSiteConfig,
  RenderMode,
  SearchHitDTO,
  SupportedLocale,
  TagDTO,
  TocItem,
} from "@openrin/contracts/lite";
import { rewriteResponsiveImagesInHtml } from "@openrin/contracts/lite";
import {
  appendSiteBatch,
  buildMediaVariantsQueryStatements,
  estimateReadingMinutes,
  estimateReadingMinutesFromLengths,
  extractImageUrlsFromHtml,
  type FastD1Client,
  fetchMediaVariantsForUrls,
  getReadSession,
  parseMediaVariantsLookup,
  parseSiteBatch,
  resolveVariantUrlOrOriginal,
  safeJson,
} from "./fast-reader-shared.ts";
import { DEFAULT_PUBLIC_SITE_CONFIG } from "./settings.ts";

export interface FastBatchState {
  tagsByEntry?: Map<number, TagDTO[]>;
  matchedTag?: TagDTO | null;
  entryTags?: TagDTO[];
  stats?: EntryStatsDTO;
  comments?: CommentDTO[];
  extras?: Record<string, unknown>;
}

export interface FastBatchContributor {
  buildStatements: (
    session: FastD1Client,
    ctx: {
      type: EntryType;
      tagSlug?: string;
      subQuery?: string;
      bindArgs?: readonly (string | number)[];
    },
  ) => D1PreparedStatement[];
  parseResults: (
    results: ReadonlyArray<D1Result<unknown>>,
    offset: number,
    state: FastBatchState,
    variantsByUrl?: MediaVariantsLookup,
  ) => number;
}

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
  plain_len?: number;
  plain_bytes?: number;
  plain_text?: string;
  rendered_html?: string;
}

export async function fetchPublishedEntriesBatchFast(
  d1: D1Database,
  options?: {
    type?: EntryType;
    tagSlug?: string;
    preloadedSite?: PublicSiteConfig;
    includeHtml?: boolean;
    contributors?: readonly FastBatchContributor[];
    pagination?: { limit: number; offset?: number; locale?: SupportedLocale };
  },
): Promise<{
  site: PublicSiteConfig;
  tag: TagDTO | null;
  htmlByEntryLocale?: Map<string, string>;
  extras?: Record<string, unknown>;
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
  const contributors = options?.contributors ?? [];
  const sqlPagination = options?.pagination;
  const session = getReadSession(d1);

  if (sqlPagination) {
    try {
      const limit = Math.max(1, sqlPagination.limit);
      const offset = Math.max(0, sqlPagination.offset ?? 0);

      const buildWhereAndArgs = (localeForFilter: SupportedLocale | null) => {
        const whereParts = ["e.type = ?", PUBLIC_ENTRY_LISTED_SQL];
        const whereArgs: (string | number)[] = [type];
        if (tagSlug) {
          whereParts.push(
            "EXISTS (SELECT 1 FROM entry_tags et INNER JOIN tags tg ON et.tag_id = tg.id WHERE et.entry_id = e.id AND tg.slug = ?)",
          );
          whereArgs.push(tagSlug);
        }
        if (localeForFilter) {
          whereParts.push(
            "EXISTS (SELECT 1 FROM entry_translations t_loc WHERE t_loc.entry_id = e.id AND t_loc.locale = ?)",
          );
          whereArgs.push(localeForFilter);
        } else {
          whereParts.push(
            "EXISTS (SELECT 1 FROM entry_translations t_any WHERE t_any.entry_id = e.id)",
          );
        }
        return { whereSql: whereParts.join(" AND "), whereArgs };
      };

      const initialHideLocale =
        preloadedSite &&
        sqlPagination.locale &&
        !preloadedSite.i18n.showUntranslatedInList &&
        sqlPagination.locale !== preloadedSite.i18n.defaultLocale
          ? sqlPagination.locale
          : null;
      const { whereSql: initWhereSql, whereArgs: initWhereArgs } =
        buildWhereAndArgs(initialHideLocale);

      // RTT 1: combine site + pageEntries + pageCount + optional tag lookup into 1 batch
      const rtt1Stmts: D1PreparedStatement[] = [];
      if (!preloadedSite) appendSiteBatch(session, rtt1Stmts);
      rtt1Stmts.push(
        session
          .prepare(
            `SELECT e.id, e.slug, e.type, e.status, e.pinned, e.listed, e.cover_image, e.published_at, e.updated_at, e.author_id, u.username, u.display_name, u.avatar_url FROM entries e LEFT JOIN users u ON e.author_id = u.id WHERE ${initWhereSql} ORDER BY e.pinned DESC, e.published_at DESC, e.id DESC LIMIT ? OFFSET ?`,
          )
          .bind(...initWhereArgs, limit, offset),
        session
          .prepare(`SELECT COUNT(*) AS total FROM entries e WHERE ${initWhereSql}`)
          .bind(...initWhereArgs),
      );
      if (tagSlug) {
        rtt1Stmts.push(
          session
            .prepare(
              `SELECT t.id, t.slug, t.name FROM tags t WHERE t.slug = ? AND EXISTS (SELECT 1 FROM entry_tags et INNER JOIN entries e ON e.id = et.entry_id WHERE et.tag_id = t.id AND e.type = ? AND ${PUBLIC_ENTRY_LISTED_SQL}) LIMIT 1`,
            )
            .bind(tagSlug, type),
        );
      }

      const rtt1Results = await session.batch(rtt1Stmts);
      const rawSiteResults = preloadedSite ? [] : rtt1Results.slice(0, 2);
      const pageOffset = preloadedSite ? 0 : 2;
      const rawSite = preloadedSite ?? parseSiteBatch(rawSiteResults);
      const reqLocale = sqlPagination.locale ?? rawSite.i18n.defaultLocale;

      let entryRows = (rtt1Results[pageOffset]?.results ?? []) as RawEntryListRow[];
      let sqlTotal = Number(
        (rtt1Results[pageOffset + 1]?.results?.[0] as { total?: number } | undefined)?.total ??
          entryRows.length,
      );
      const matchedTagRow = tagSlug
        ? ((rtt1Results[pageOffset + 2]?.results?.[0] ?? null) as TagDTO | null)
        : null;

      // Rare case: !preloadedSite with showUntranslatedInList=false and non-default locale
      const needsStrictLocaleFilter =
        !preloadedSite &&
        !rawSite.i18n.showUntranslatedInList &&
        reqLocale !== rawSite.i18n.defaultLocale;
      if (needsStrictLocaleFilter) {
        const { whereSql, whereArgs } = buildWhereAndArgs(reqLocale);
        const strictRes = await session.batch([
          session
            .prepare(
              `SELECT e.id, e.slug, e.type, e.status, e.pinned, e.listed, e.cover_image, e.published_at, e.updated_at, e.author_id, u.username, u.display_name, u.avatar_url FROM entries e LEFT JOIN users u ON e.author_id = u.id WHERE ${whereSql} ORDER BY e.pinned DESC, e.published_at DESC, e.id DESC LIMIT ? OFFSET ?`,
            )
            .bind(...whereArgs, limit, offset),
          session
            .prepare(`SELECT COUNT(*) AS total FROM entries e WHERE ${whereSql}`)
            .bind(...whereArgs),
        ]);
        entryRows = (strictRes[0]?.results ?? []) as RawEntryListRow[];
        sqlTotal = Number(
          (strictRes[1]?.results?.[0] as { total?: number } | undefined)?.total ?? entryRows.length,
        );
      }

      const entryIds = entryRows.map((r) => r.id);
      const trRows: RawEntryLightTrRow[] = [];
      const tagsByEntry = new Map<number, TagDTO[]>();
      const shouldLoadTags = contributors.length > 0 || Boolean(tagSlug);

      const mediaUrls: Array<string | null | undefined> = preloadedSite
        ? []
        : [rawSite.siteAvatar, rawSite.siteFavicon];
      for (const e of entryRows) {
        mediaUrls.push(e.cover_image, e.avatar_url);
      }
      const variantStmts = buildMediaVariantsQueryStatements(session, mediaUrls);

      // RTT 2: combine entry_translations + entry_tags + media_variants into 1 batch
      const hydrateStmts: D1PreparedStatement[] = [];
      const CHUNK = 80;
      if (entryIds.length > 0) {
        const trCols = includeHtml
          ? "t.entry_id, t.locale, t.title, t.summary, t.ai_summary, COALESCE(LENGTH(t.plain_text), 0) AS plain_len, COALESCE(LENGTH(CAST(t.plain_text AS BLOB)), 0) AS plain_bytes, CASE WHEN t.locale = ? OR t.sort_order = 0 THEN t.rendered_html ELSE '' END AS rendered_html"
          : "t.entry_id, t.locale, t.title, t.summary, t.ai_summary, COALESCE(LENGTH(t.plain_text), 0) AS plain_len, COALESCE(LENGTH(CAST(t.plain_text AS BLOB)), 0) AS plain_bytes";

        for (let i = 0; i < entryIds.length; i += CHUNK) {
          const chunk = entryIds.slice(i, i + CHUNK);
          const placeholders = chunk.map(() => "?").join(", ");
          const trBind = includeHtml ? [reqLocale, ...chunk] : chunk;
          hydrateStmts.push(
            session
              .prepare(
                `SELECT ${trCols} FROM entry_translations t WHERE t.entry_id IN (${placeholders}) ORDER BY t.sort_order ASC, t.id ASC`,
              )
              .bind(...trBind),
          );
          if (shouldLoadTags) {
            hydrateStmts.push(
              session
                .prepare(
                  `SELECT et.entry_id, tg.id AS tag_id, tg.slug, tg.name FROM entry_tags et INNER JOIN tags tg ON et.tag_id = tg.id WHERE et.entry_id IN (${placeholders})`,
                )
                .bind(...chunk),
            );
          }
        }
      }

      let variantsByUrl: Map<string, readonly MediaVariantDTO[]> = new Map();
      const rtt2Stmts = [...hydrateStmts, ...variantStmts];
      if (rtt2Stmts.length > 0) {
        let rtt2Results: D1Result<unknown>[];
        try {
          rtt2Results =
            rtt2Stmts.length === 1 ? [await rtt2Stmts[0]!.all()] : await session.batch(rtt2Stmts);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (
            variantStmts.length > 0 &&
            (msg.includes("no such table: media_variants") || msg.includes("no such column: width"))
          ) {
            rtt2Results =
              hydrateStmts.length === 0
                ? []
                : hydrateStmts.length === 1
                  ? [await hydrateStmts[0]!.all()]
                  : await session.batch(hydrateStmts);
          } else {
            throw err;
          }
        }

        let hIdx = 0;
        for (let i = 0; i < entryIds.length; i += CHUNK) {
          const trRes = rtt2Results[hIdx++];
          if (trRes?.results) {
            trRows.push(...(trRes.results as RawEntryLightTrRow[]));
          }
          if (shouldLoadTags) {
            const tagRes = rtt2Results[hIdx++];
            for (const row of (tagRes?.results ?? []) as Array<{
              entry_id: number;
              tag_id: number;
              slug: string;
              name: string;
            }>) {
              const list = tagsByEntry.get(row.entry_id) ?? [];
              list.push({ id: row.tag_id, slug: row.slug, name: row.name });
              tagsByEntry.set(row.entry_id, list);
            }
          }
        }

        if (rtt2Results.length > hydrateStmts.length) {
          const variantRows: Parameters<typeof parseMediaVariantsLookup>[0][number][] = [];
          for (let vIdx = hydrateStmts.length; vIdx < rtt2Results.length; vIdx++) {
            const res = rtt2Results[vIdx];
            if (res?.results) {
              variantRows.push(
                ...(res.results as Parameters<typeof parseMediaVariantsLookup>[0][number][]),
              );
            }
          }
          variantsByUrl = parseMediaVariantsLookup(variantRows);
        }
      }

      const site = preloadedSite ?? parseSiteBatch(rawSiteResults, variantsByUrl);

      const htmlByEntryLocale = includeHtml ? new Map<string, string>() : undefined;
      const trByEntry = new Map<number, RawEntryLightTrRow[]>();
      for (const tr of trRows) {
        const list = trByEntry.get(tr.entry_id) ?? [];
        list.push(tr);
        trByEntry.set(tr.entry_id, list);
        if (htmlByEntryLocale && tr.rendered_html) {
          htmlByEntryLocale.set(`${tr.entry_id}:${tr.locale}`, tr.rendered_html);
        }
      }

      return {
        site,
        tag: matchedTagRow,
        extras: {},
        ...(htmlByEntryLocale ? { htmlByEntryLocale } : {}),
        mapEntries(locale) {
          const defaultLocale = site.i18n.defaultLocale;
          const hideForLocale = !site.i18n.showUntranslatedInList && locale !== defaultLocale;
          const items: EntrySummaryDTO[] = [];
          for (const entry of entryRows) {
            const list = trByEntry.get(entry.id) ?? [];
            if (list.length === 0) continue;
            const exact = list.find((t) => t.locale === locale);
            if (hideForLocale && !exact) continue;
            const chosen = exact ?? list[0];
            if (!chosen) continue;
            items.push({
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
              tags: tagsByEntry.get(entry.id) ?? [],
              locale: chosen.locale as SupportedLocale,
              requestedLocale: locale,
              isFallbackLocale: chosen.locale !== locale,
              availableLocales: list.map((t) => t.locale as SupportedLocale),
              title: chosen.title,
              summary: chosen.summary,
              aiSummary: chosen.ai_summary ?? null,
              readingTimeMinutes:
                chosen.plain_text !== undefined
                  ? estimateReadingMinutes(chosen.plain_text)
                  : estimateReadingMinutesFromLengths(
                      Number(chosen.plain_len ?? 0),
                      Number(chosen.plain_bytes ?? 0),
                    ),
            });
          }
          return { items, total: sqlTotal };
        },
        buildTagCounts() {
          const counts = new Map<number, TagDTO>();
          for (const entry of entryRows) {
            for (const tag of tagsByEntry.get(entry.id) ?? []) {
              const prev = counts.get(tag.id);
              if (prev) prev.count = (prev.count ?? 0) + 1;
              else counts.set(tag.id, { ...tag, count: 1 });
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

  const trCols = includeHtml
    ? "t.entry_id, t.locale, t.title, t.summary, t.ai_summary, COALESCE(LENGTH(t.plain_text), 0) AS plain_len, COALESCE(LENGTH(CAST(t.plain_text AS BLOB)), 0) AS plain_bytes, t.rendered_html"
    : "t.entry_id, t.locale, t.title, t.summary, t.ai_summary, COALESCE(LENGTH(t.plain_text), 0) AS plain_len, COALESCE(LENGTH(CAST(t.plain_text AS BLOB)), 0) AS plain_bytes";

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
  );
  for (const contrib of contributors) {
    stmts.push(...contrib.buildStatements(session, { type, tagSlug }));
  }

  try {
    const results = await session.batch(stmts);
    let idx = preloadedSite ? 0 : 2;
    const rawSite = preloadedSite ?? parseSiteBatch(results);
    const entryRows = (results[idx++]?.results ?? []) as RawEntryListRow[];
    const trRows = (results[idx++]?.results ?? []) as RawEntryLightTrRow[];

    const batchState: FastBatchState = { extras: {} };
    for (const contrib of contributors) {
      idx += contrib.parseResults(results, idx, batchState, new Map());
    }
    const matchedTagRow = batchState.matchedTag ?? null;
    const tagsByEntry = batchState.tagsByEntry ?? new Map<number, TagDTO[]>();

    const mediaUrls: Array<string | null | undefined> = preloadedSite
      ? []
      : [rawSite.siteAvatar, rawSite.siteFavicon];
    for (const e of entryRows) {
      mediaUrls.push(e.cover_image, e.avatar_url);
    }
    const variantsByUrl = await fetchMediaVariantsForUrls(session, mediaUrls);
    const site = preloadedSite ?? parseSiteBatch(results, variantsByUrl);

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

    const filterEntriesForLocale = (locale: SupportedLocale) => {
      const defaultLocale = site.i18n.defaultLocale;
      const hideUntranslated = !site.i18n.showUntranslatedInList && locale !== defaultLocale;
      const filtered: Array<{
        entry: RawEntryListRow;
        entryTagList: TagDTO[];
        list: RawEntryLightTrRow[];
        chosen: RawEntryLightTrRow;
      }> = [];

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
        filtered.push({ entry, entryTagList, list, chosen });
      }
      return filtered;
    };

    return {
      site,
      tag: matchedTagRow,
      extras: batchState.extras,
      ...(htmlByEntryLocale ? { htmlByEntryLocale } : {}),
      mapEntries(locale, pagination) {
        const filtered = filterEntriesForLocale(locale);
        const total = filtered.length;
        const limit = pagination?.limit ?? site.pageSize;
        const offset = pagination?.offset ?? 0;
        const sliced = filtered.slice(offset, offset + limit);
        const items: EntrySummaryDTO[] = sliced.map(({ entry, entryTagList, list, chosen }) => ({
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
          readingTimeMinutes:
            chosen.plain_text !== undefined
              ? estimateReadingMinutes(chosen.plain_text)
              : estimateReadingMinutesFromLengths(
                  Number(chosen.plain_len ?? 0),
                  Number(chosen.plain_bytes ?? 0),
                ),
        }));
        return { items, total };
      },
      buildTagCounts(locale) {
        const filtered = filterEntriesForLocale(locale);
        const counts = new Map<number, TagDTO>();
        for (const { entryTagList } of filtered) {
          for (const tag of entryTagList) {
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
  plain_text: string;
  content_md: string;
  rendered_html: string;
  toc_json: string;
  features_json: string;
  render_version: number;
  render_mode: string;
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
  options?: { type?: "post" | "page"; contributors?: readonly FastBatchContributor[] },
): Promise<{
  site: PublicSiteConfig;
  extras?: Record<string, unknown>;
  buildEntry: (locale: SupportedLocale) => {
    entry: EntryDetailDTO;
    stats: EntryStatsDTO;
    comments: CommentDTO[];
    extras?: Record<string, unknown>;
  } | null;
}> {
  const session = getReadSession(d1);
  const contributors = options?.contributors ?? [];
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
  );
  for (const contrib of contributors) {
    stmts.push(
      ...contrib.buildStatements(session, {
        type: options?.type ?? "post",
        subQuery,
        bindArgs,
      }),
    );
  }

  try {
    const results = await session.batch(stmts);
    let idx = preloadedSite ? 0 : 2;
    const rawSite = preloadedSite ?? parseSiteBatch(results);
    const entryRow = (results[idx++]?.results?.[0] ?? null) as RawEntryListRow | null;
    const trRows = (results[idx++]?.results ?? []) as RawEntryDetailTrRow[];

    const mediaUrls: Array<string | null | undefined> = preloadedSite
      ? []
      : [rawSite.siteAvatar, rawSite.siteFavicon];
    if (entryRow) {
      mediaUrls.push(entryRow.cover_image, entryRow.avatar_url);
    }
    for (const tr of trRows) {
      if (tr.rendered_html) {
        mediaUrls.push(...extractImageUrlsFromHtml(tr.rendered_html));
      }
    }
    const variantsByUrl = await fetchMediaVariantsForUrls(session, mediaUrls);
    const site = preloadedSite ?? parseSiteBatch(results, variantsByUrl);

    const batchState: FastBatchState = { extras: {} };
    for (const contrib of contributors) {
      idx += contrib.parseResults(results, idx, batchState, variantsByUrl);
    }

    return {
      site,
      extras: batchState.extras,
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
          tags: batchState.entryTags ?? [],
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

        const stats: EntryStatsDTO = batchState.stats ?? {
          entryId: entryRow.id,
          pv: 0,
          uv: 0,
        };

        const comments: CommentDTO[] = batchState.comments ?? [];

        return { entry, stats, comments, extras: batchState.extras };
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
