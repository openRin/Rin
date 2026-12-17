import type {
  CommentDTO,
  EntryStatsDTO,
  EntryStatus,
  EntrySummaryDTO,
  EntryType,
  MediaVariantsLookup,
  PublicSiteConfig,
  SupportedLocale,
  TagDTO,
} from "@openrin/contracts/lite";
import {
  appendSiteBatch,
  estimateReadingMinutes,
  estimateReadingMinutesFromLengths,
  type FastD1Client,
  getReadSession,
  isMissingTableError,
  parseSiteBatch,
  resolveVariantUrlOrOriginal,
} from "./fast-reader-shared.ts";
import { DEFAULT_PUBLIC_SITE_CONFIG } from "./settings.ts";

export interface FastBatchState {
  tagsByEntry?: Map<number, TagDTO[]>;
  matchedTag?: TagDTO | null;
  entryTags?: TagDTO[];
  stats?: EntryStatsDTO;
  comments?: CommentDTO[];
  variantsByUrl?: MediaVariantsLookup;
  extras?: Record<string, unknown>;
}

export interface FastBatchFilterPlan {
  whereSql: string;
  whereArgs: readonly (string | number)[];
  rtt1Statements?: D1PreparedStatement[];
  parseRtt1?: (
    results: ReadonlyArray<D1Result<unknown>>,
    offset: number,
    state: FastBatchState,
  ) => number;
}

export interface FastBatchContributor {
  buildFilter?: (
    session: FastD1Client,
    ctx: { type: EntryType; tagSlug?: string },
  ) => FastBatchFilterPlan | null;
  buildStatements?: (
    session: FastD1Client,
    ctx: {
      type: EntryType;
      tagSlug?: string;
      entryIds?: readonly number[];
      mediaUrls?: readonly string[];
      subQuery?: string;
      bindArgs?: readonly (string | number)[];
    },
  ) => D1PreparedStatement[];
  parseResults?: (
    results: ReadonlyArray<D1Result<unknown>>,
    offset: number,
    state: FastBatchState,
    variantsByUrl?: MediaVariantsLookup,
    stmtCount?: number,
  ) => number;
  afterBatch?: (
    session: FastD1Client,
    ctx: { mediaUrls: readonly string[] },
    state: FastBatchState,
  ) => Promise<void>;
}

export interface RawEntryListRow {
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

interface RawEntryLightTrRow {
  entry_id: number;
  locale: string;
  title: string;
  summary: string;
  ai_summary: string | null;
  plain_len?: number;
  plain_bytes?: number;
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
}> {
  const type: EntryType = options?.type ?? "post";
  const tagSlug = options?.tagSlug?.trim() || undefined;
  const preloadedSite = options?.preloadedSite;
  const includeHtml = Boolean(options?.includeHtml);
  const contributors = options?.contributors ?? [];
  const sqlPagination = options?.pagination;
  const limit = Math.max(1, sqlPagination?.limit ?? 500);
  const offset = Math.max(0, sqlPagination?.offset ?? 0);
  const session = getReadSession(d1);

  try {
    const filterPlans: FastBatchFilterPlan[] = [];
    for (const contrib of contributors) {
      const plan = contrib.buildFilter?.(session, { type, tagSlug });
      if (plan) filterPlans.push(plan);
    }

    const buildWhereAndArgs = (localeForFilter: SupportedLocale | null) => {
      const whereParts = ["e.type = ?", PUBLIC_ENTRY_LISTED_SQL];
      const whereArgs: (string | number)[] = [type];
      for (const plan of filterPlans) {
        if (plan.whereSql) {
          whereParts.push(plan.whereSql);
          whereArgs.push(...plan.whereArgs);
        }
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
      sqlPagination?.locale &&
      !preloadedSite.i18n.showUntranslatedInList &&
      sqlPagination.locale !== preloadedSite.i18n.defaultLocale
        ? sqlPagination.locale
        : null;
    const { whereSql: initWhereSql, whereArgs: initWhereArgs } =
      buildWhereAndArgs(initialHideLocale);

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
    for (const plan of filterPlans) {
      if (plan.rtt1Statements?.length) {
        rtt1Stmts.push(...plan.rtt1Statements);
      }
    }

    const rtt1Results = await session.batch(rtt1Stmts);
    const rawSiteResults = preloadedSite ? [] : rtt1Results.slice(0, 2);
    let rtt1Offset = preloadedSite ? 0 : 2;
    const rawSite = preloadedSite ?? parseSiteBatch(rawSiteResults);
    const reqLocale = sqlPagination?.locale ?? rawSite.i18n.defaultLocale;

    let entryRows = (rtt1Results[rtt1Offset++]?.results ?? []) as RawEntryListRow[];
    let sqlTotal = Number(
      (rtt1Results[rtt1Offset++]?.results?.[0] as { total?: number } | undefined)?.total ??
        entryRows.length,
    );

    const batchState: FastBatchState = { extras: {} };
    for (const plan of filterPlans) {
      const count = plan.rtt1Statements?.length ?? 0;
      if (count > 0 && plan.parseRtt1) {
        rtt1Offset += plan.parseRtt1(rtt1Results, rtt1Offset, batchState);
      } else {
        rtt1Offset += count;
      }
    }

    if (
      !preloadedSite &&
      !rawSite.i18n.showUntranslatedInList &&
      reqLocale !== rawSite.i18n.defaultLocale
    ) {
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
    const mediaUrls: string[] = [];
    const pushUrl = (u: string | null | undefined) => {
      if (u) mediaUrls.push(u);
    };
    if (!preloadedSite) {
      pushUrl(rawSite.siteAvatar);
      pushUrl(rawSite.siteFavicon);
    }
    for (const row of entryRows) {
      pushUrl(row.cover_image);
      pushUrl(row.avatar_url);
    }

    const hydrateStmts: D1PreparedStatement[] = [];
    const CHUNK = 80;
    let trChunkCount = 0;
    if (entryIds.length > 0) {
      const trCols = includeHtml
        ? "t.entry_id, t.locale, t.title, t.summary, t.ai_summary, COALESCE(LENGTH(t.plain_text), 0) AS plain_len, COALESCE(LENGTH(CAST(t.plain_text AS BLOB)), 0) AS plain_bytes, CASE WHEN t.locale = ? OR t.sort_order = 0 THEN t.rendered_html ELSE '' END AS rendered_html"
        : "t.entry_id, t.locale, t.title, t.summary, t.ai_summary, COALESCE(LENGTH(t.plain_text), 0) AS plain_len, COALESCE(LENGTH(CAST(t.plain_text AS BLOB)), 0) AS plain_bytes";
      for (let i = 0; i < entryIds.length; i += CHUNK) {
        const chunk = entryIds.slice(i, i + CHUNK);
        const placeholders = chunk.map(() => "?").join(", ");
        const trBind: (string | number)[] = includeHtml ? [reqLocale, ...chunk] : chunk;
        hydrateStmts.push(
          session
            .prepare(
              `SELECT ${trCols} FROM entry_translations t WHERE t.entry_id IN (${placeholders}) ORDER BY t.entry_id ASC, t.sort_order ASC, t.id ASC`,
            )
            .bind(...trBind),
        );
        trChunkCount++;
      }
    }

    const contribCounts: number[] = [];
    for (const contrib of contributors) {
      const cStmts =
        contrib.buildStatements?.(session, { type, tagSlug, entryIds, mediaUrls }) ?? [];
      contribCounts.push(cStmts.length);
      hydrateStmts.push(...cStmts);
    }

    const trRows: RawEntryLightTrRow[] = [];
    if (hydrateStmts.length > 0) {
      const rtt2Results =
        hydrateStmts.length === 1
          ? [await hydrateStmts[0]!.all()]
          : await session.batch(hydrateStmts);

      let hIdx = 0;
      for (let i = 0; i < trChunkCount; i++) {
        const trRes = rtt2Results[hIdx++];
        if (trRes?.results) trRows.push(...(trRes.results as RawEntryLightTrRow[]));
      }

      for (let c = 0; c < contributors.length; c++) {
        const count = contribCounts[c] ?? 0;
        if (count === 0) continue;
        const parsed =
          contributors[c]!.parseResults?.(
            rtt2Results,
            hIdx,
            batchState,
            batchState.variantsByUrl,
            count,
          ) ?? count;
        hIdx += parsed > 0 ? parsed : count;
      }
    }

    const variantsByUrl: MediaVariantsLookup = batchState.variantsByUrl ?? new Map();
    const tagsByEntry = batchState.tagsByEntry ?? new Map<number, TagDTO[]>();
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
      tag: batchState.matchedTag ?? null,
      extras: batchState.extras,
      ...(htmlByEntryLocale ? { htmlByEntryLocale } : {}),
      mapEntries(locale, pageOverride) {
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
            readingTimeMinutes: estimateReadingMinutesFromLengths(
              Number(chosen.plain_len ?? 0),
              Number(chosen.plain_bytes ?? 0),
            ),
          });
        }
        if (
          pageOverride &&
          (pageOverride.limit !== undefined || pageOverride.offset !== undefined)
        ) {
          const off = Math.max(0, pageOverride.offset ?? 0);
          const lim = Math.max(1, pageOverride.limit ?? items.length);
          return { items: items.slice(off, off + lim), total: items.length };
        }
        const jsFiltered = hideForLocale && sqlPagination?.locale !== locale;
        return { items, total: jsFiltered ? items.length : sqlTotal };
      },
    };
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
    return {
      site: preloadedSite ?? DEFAULT_PUBLIC_SITE_CONFIG,
      tag: null,
      mapEntries: () => ({ items: [], total: 0 }),
    };
  }
}
