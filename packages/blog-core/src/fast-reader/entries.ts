import type {
  MediaVariantsLookup,
  PublicSiteConfig,
  SupportedLocale,
} from "@openrin/contracts/lite";
import { DEFAULT_PUBLIC_SITE_CONFIG } from "@openrin/core";
import type { EntrySummaryDTO, EntryType, TagDTO } from "../contracts/index.ts";
import {
  buildPublishedWhereAndArgs,
  type FastBatchContributor,
  type FastBatchFilterPlan,
  type FastBatchState,
  formatAutoExcerpt,
  isMissingPasswordColumnError,
  mapEntrySummaryRows,
  PUBLIC_ENTRY_LISTED_SQL,
  PUBLIC_ENTRY_VIEWABLE_SQL,
  type RawEntryLightTrRow,
  type RawEntryListRow,
  SQL_NOW_UTC,
} from "./entry-rows.ts";
import {
  appendSiteBatch,
  getReadSession,
  isMissingTableError,
  parseSiteBatch,
  SITE_BATCH_STMT_COUNT,
} from "./shared.ts";

export {
  type FastBatchContributor,
  type FastBatchFilterPlan,
  type FastBatchState,
  formatAutoExcerpt,
  isMissingPasswordColumnError,
  PUBLIC_ENTRY_LISTED_SQL,
  PUBLIC_ENTRY_VIEWABLE_SQL,
  type RawEntryListRow,
  SQL_NOW_UTC,
};

export async function fetchPublishedEntriesBatchFast(
  d1: D1Database,
  options?: {
    type?: EntryType;
    tagSlug?: string;
    categorySlug?: string;
    categoryIds?: readonly number[];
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
  const categorySlug = options?.categorySlug?.trim() || undefined;
  const categoryIds = options?.categoryIds?.length ? options.categoryIds : undefined;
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
      const plan = contrib.buildFilter?.(session, { type, tagSlug, categorySlug, categoryIds });
      if (plan) filterPlans.push(plan);
    }

    const initialHideLocale =
      preloadedSite &&
      sqlPagination?.locale &&
      !preloadedSite.i18n.showUntranslatedInList &&
      sqlPagination.locale !== preloadedSite.i18n.defaultLocale
        ? sqlPagination.locale
        : null;
    const { whereSql: initWhereSql, whereArgs: initWhereArgs } = buildPublishedWhereAndArgs(
      type,
      filterPlans,
      initialHideLocale,
    );

    const buildRtt1Stmts = (includePasswordCols: boolean): D1PreparedStatement[] => {
      const passwordCols = includePasswordCols ? ", e.password_hash, e.password_hint" : "";
      const stmts: D1PreparedStatement[] = [];
      if (!preloadedSite) appendSiteBatch(session, stmts);
      stmts.push(
        session
          .prepare(
            `SELECT e.id, e.slug, e.type, e.status, e.pinned, e.listed, e.cover_image${passwordCols}, e.published_at, e.updated_at, e.author_id, u.username, u.display_name, u.avatar_url FROM entries e LEFT JOIN users u ON e.author_id = u.id WHERE ${initWhereSql} ORDER BY e.pinned DESC, e.published_at DESC, e.id DESC LIMIT ? OFFSET ?`,
          )
          .bind(...initWhereArgs, limit, offset),
        session
          .prepare(`SELECT COUNT(*) AS total FROM entries e WHERE ${initWhereSql}`)
          .bind(...initWhereArgs),
      );
      for (const plan of filterPlans) {
        if (plan.rtt1Statements?.length) {
          stmts.push(...plan.rtt1Statements);
        }
      }
      return stmts;
    };

    let hasPasswordCols = true;
    let rtt1Results: D1Result<unknown>[];
    try {
      rtt1Results = await session.batch(buildRtt1Stmts(true));
    } catch (err) {
      if (!isMissingPasswordColumnError(err)) throw err;
      hasPasswordCols = false;
      rtt1Results = await session.batch(buildRtt1Stmts(false));
    }
    const rawSiteResults = preloadedSite ? [] : rtt1Results.slice(0, SITE_BATCH_STMT_COUNT);
    let rtt1Offset = preloadedSite ? 0 : SITE_BATCH_STMT_COUNT;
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
      const { whereSql, whereArgs } = buildPublishedWhereAndArgs(type, filterPlans, reqLocale);
      const passwordCols = hasPasswordCols ? ", e.password_hash, e.password_hint" : "";
      const strictRes = await session.batch([
        session
          .prepare(
            `SELECT e.id, e.slug, e.type, e.status, e.pinned, e.listed, e.cover_image${passwordCols}, e.published_at, e.updated_at, e.author_id, u.username, u.display_name, u.avatar_url FROM entries e LEFT JOIN users u ON e.author_id = u.id WHERE ${whereSql} ORDER BY e.pinned DESC, e.published_at DESC, e.id DESC LIMIT ? OFFSET ?`,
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
      const excerptExpr =
        "CASE WHEN TRIM(COALESCE(t.summary, '')) = '' THEN SUBSTR(COALESCE(t.plain_text, ''), 1, 480) ELSE '' END AS excerpt_text";
      const trCols = includeHtml
        ? `t.entry_id, t.locale, t.title, t.summary, t.ai_summary, ${excerptExpr}, COALESCE(LENGTH(t.plain_text), 0) AS plain_len, COALESCE(LENGTH(CAST(t.plain_text AS BLOB)), 0) AS plain_bytes, CASE WHEN t.locale = ? OR t.sort_order = 0 THEN t.rendered_html ELSE '' END AS rendered_html`
        : `t.entry_id, t.locale, t.title, t.summary, t.ai_summary, ${excerptExpr}, COALESCE(LENGTH(t.plain_text), 0) AS plain_len, COALESCE(LENGTH(CAST(t.plain_text AS BLOB)), 0) AS plain_bytes`;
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
        contrib.buildStatements?.(session, {
          type,
          tagSlug,
          categorySlug,
          categoryIds,
          entryIds,
          mediaUrls,
        }) ?? [];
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
    const categoryByEntry = batchState.categoryByEntry;
    const site = preloadedSite ?? parseSiteBatch(rawSiteResults, variantsByUrl);

    const protectedEntryIds = new Set(
      entryRows.filter((row) => Boolean(row.password_hash)).map((row) => row.id),
    );
    const htmlByEntryLocale = includeHtml ? new Map<string, string>() : undefined;
    const trByEntry = new Map<number, RawEntryLightTrRow[]>();
    for (const tr of trRows) {
      const list = trByEntry.get(tr.entry_id) ?? [];
      list.push(tr);
      trByEntry.set(tr.entry_id, list);
      if (htmlByEntryLocale && tr.rendered_html && !protectedEntryIds.has(tr.entry_id)) {
        htmlByEntryLocale.set(`${tr.entry_id}:${tr.locale}`, tr.rendered_html);
      }
    }

    return {
      site,
      tag: batchState.matchedTag ?? null,
      extras: batchState.extras,
      ...(htmlByEntryLocale ? { htmlByEntryLocale } : {}),
      mapEntries: (locale, pageOverride) =>
        mapEntrySummaryRows({
          entryRows,
          trByEntry,
          tagsByEntry,
          categoryByEntry,
          variantsByUrl,
          site,
          locale,
          sqlTotal,
          sqlPaginationLocale: sqlPagination?.locale,
          pageOverride,
        }),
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
