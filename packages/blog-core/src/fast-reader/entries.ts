import type {
  MediaBlurHashLookup,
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
  isMissingPinnedAtColumnError,
  mapEntrySummaryRows,
  PUBLIC_ENTRY_LISTED_SQL,
  PUBLIC_ENTRY_VIEWABLE_SQL,
  type RawEntryLightTrRow,
  type RawEntryListRow,
  SQL_NOW_UTC,
  sortEmbeddedTranslations,
} from "./entry-rows.ts";
import {
  appendSiteBatch,
  getReadSession,
  isMissingTableError,
  parseSiteBatch,
  SITE_BATCH_STMT_COUNT,
  safeJson,
} from "./shared.ts";

export {
  type FastBatchContributor,
  type FastBatchFilterPlan,
  type FastBatchState,
  formatAutoExcerpt,
  isMissingPasswordColumnError,
  isMissingPinnedAtColumnError,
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

    const buildOrderSql = (prefix: string, includePinnedAtCol: boolean) =>
      includePinnedAtCol
        ? `${prefix}pinned DESC, COALESCE(${prefix}pinned_at, ${prefix}published_at, ${prefix}updated_at) DESC, ${prefix}published_at DESC, ${prefix}id DESC`
        : `${prefix}pinned DESC, ${prefix}published_at DESC, ${prefix}id DESC`;

    const buildEntriesWithTrSql = (
      whereSql: string,
      includePasswordCols: boolean,
      includePinnedAtCol: boolean,
      withHtml: boolean,
    ): string => {
      const passwordCols = includePasswordCols ? ", e.password_hash, e.password_hint" : "";
      const pinnedAtCol = includePinnedAtCol ? ", e.pinned_at" : "";
      const htmlField = withHtml
        ? ", 'rendered_html', CASE WHEN t.locale = ? OR t.sort_order = 0 THEN t.rendered_html ELSE '' END"
        : "";
      return `WITH page_entries AS (SELECT e.id, e.slug, e.type, e.status, e.pinned${pinnedAtCol}, e.listed, e.cover_image${passwordCols}, e.published_at, e.updated_at, e.author_id, u.username, u.display_name, u.avatar_url, COUNT(*) OVER() AS _total FROM entries e LEFT JOIN users u ON e.author_id = u.id WHERE ${whereSql} ORDER BY ${buildOrderSql("e.", includePinnedAtCol)} LIMIT ? OFFSET ?) SELECT pe.*, COALESCE((SELECT json_group_array(json_object('entry_id', t.entry_id, 'locale', t.locale, 'title', t.title, 'summary', t.summary, 'ai_summary', t.ai_summary, 'excerpt_text', CASE WHEN TRIM(COALESCE(t.summary, '')) = '' THEN SUBSTR(COALESCE(t.plain_text, ''), 1, 480) ELSE '' END, 'plain_len', COALESCE(LENGTH(t.plain_text), 0), 'plain_bytes', COALESCE(LENGTH(CAST(t.plain_text AS BLOB)), 0), 'sort_order', t.sort_order, 'id', t.id${htmlField})) FROM entry_translations t WHERE t.entry_id = pe.id), '[]') AS _translations_json FROM page_entries pe ORDER BY ${buildOrderSql("pe.", includePinnedAtCol)}`;
    };

    const buildInitPageSubQuery = (includePinnedAtCol: boolean) =>
      `SELECT e.id FROM entries e WHERE ${initWhereSql} ORDER BY ${buildOrderSql("e.", includePinnedAtCol)} LIMIT ? OFFSET ?`;
    const initPageBindArgs: (string | number)[] = [...initWhereArgs, limit, offset];
    const canUseSubQuery = initPageBindArgs.length <= 60;
    const initHtmlLocale = sqlPagination?.locale ?? preloadedSite?.i18n.defaultLocale ?? null;
    const includeHtmlInRtt1 = includeHtml && initHtmlLocale !== null;

    const buildRtt1Stmts = (
      includePasswordCols: boolean,
      includePinnedAtCol: boolean,
    ): { stmts: D1PreparedStatement[]; rtt1ContribCounts: number[] } => {
      const stmts: D1PreparedStatement[] = [];
      if (!preloadedSite) appendSiteBatch(session, stmts);
      const mainBind: (string | number)[] = includeHtmlInRtt1
        ? [...initWhereArgs, limit, offset, initHtmlLocale]
        : [...initWhereArgs, limit, offset];
      stmts.push(
        session
          .prepare(
            buildEntriesWithTrSql(
              initWhereSql,
              includePasswordCols,
              includePinnedAtCol,
              includeHtmlInRtt1,
            ),
          )
          .bind(...mainBind),
      );
      for (const plan of filterPlans) {
        if (plan.rtt1Statements?.length) {
          stmts.push(...plan.rtt1Statements);
        }
      }
      const rtt1ContribCounts: number[] = [];
      const initPageSubQuery = buildInitPageSubQuery(includePinnedAtCol);
      if (canUseSubQuery) {
        for (const contrib of contributors) {
          const cStmts =
            contrib.buildStatements?.(session, {
              type,
              tagSlug,
              categorySlug,
              categoryIds,
              pageSubQuery: initPageSubQuery,
              pageBindArgs: initPageBindArgs,
            }) ?? [];
          rtt1ContribCounts.push(cStmts.length);
          stmts.push(...cStmts);
        }
      }
      return { stmts, rtt1ContribCounts };
    };

    let hasPasswordCols = true;
    let hasPinnedAtCol = true;
    let builtRtt1 = buildRtt1Stmts(true, true);
    let rtt1Results: D1Result<unknown>[] = [];
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        rtt1Results = await session.batch(builtRtt1.stmts);
        break;
      } catch (err) {
        if (hasPasswordCols && isMissingPasswordColumnError(err)) {
          hasPasswordCols = false;
        } else if (hasPinnedAtCol && isMissingPinnedAtColumnError(err)) {
          hasPinnedAtCol = false;
        } else {
          throw err;
        }
        builtRtt1 = buildRtt1Stmts(hasPasswordCols, hasPinnedAtCol);
      }
    }
    const rawSiteResults = preloadedSite ? [] : rtt1Results.slice(0, SITE_BATCH_STMT_COUNT);
    let rtt1Offset = preloadedSite ? 0 : SITE_BATCH_STMT_COUNT;
    const rawSite = preloadedSite ?? parseSiteBatch(rawSiteResults);
    const reqLocale = sqlPagination?.locale ?? rawSite.i18n.defaultLocale;

    let entryRows = (rtt1Results[rtt1Offset++]?.results ?? []) as RawEntryListRow[];
    let usedWhereSql = initWhereSql;
    let usedWhereArgs = initWhereArgs;
    let hasHtmlRows = includeHtmlInRtt1;
    let contribsResolvedInRtt1 = canUseSubQuery;

    const batchState: FastBatchState = { extras: {} };
    for (const plan of filterPlans) {
      const count = plan.rtt1Statements?.length ?? 0;
      if (count > 0 && plan.parseRtt1) {
        rtt1Offset += plan.parseRtt1(rtt1Results, rtt1Offset, batchState);
      } else {
        rtt1Offset += count;
      }
    }

    if (canUseSubQuery) {
      for (let c = 0; c < contributors.length; c++) {
        const count = builtRtt1.rtt1ContribCounts[c] ?? 0;
        if (count === 0) continue;
        const parsed =
          contributors[c]!.parseResults?.(
            rtt1Results,
            rtt1Offset,
            batchState,
            batchState.variantsByUrl,
            count,
          ) ?? count;
        rtt1Offset += parsed > 0 ? parsed : count;
      }
    }

    if (
      !preloadedSite &&
      !rawSite.i18n.showUntranslatedInList &&
      reqLocale !== rawSite.i18n.defaultLocale
    ) {
      const { whereSql, whereArgs } = buildPublishedWhereAndArgs(type, filterPlans, reqLocale);
      usedWhereSql = whereSql;
      usedWhereArgs = whereArgs;
      hasHtmlRows = includeHtml;
      contribsResolvedInRtt1 = false;
      const strictBind: (string | number)[] = includeHtml
        ? [...whereArgs, limit, offset, reqLocale]
        : [...whereArgs, limit, offset];
      const strictRes = await session
        .prepare(buildEntriesWithTrSql(whereSql, hasPasswordCols, hasPinnedAtCol, includeHtml))
        .bind(...strictBind)
        .all<RawEntryListRow>();
      entryRows = strictRes.results ?? [];
    }

    let sqlTotal = 0;
    if (entryRows.length > 0) {
      sqlTotal = Number(entryRows[0]!._total ?? entryRows.length);
    } else if (offset > 0) {
      const countRow = await session
        .prepare(`SELECT COUNT(*) AS total FROM entries e WHERE ${usedWhereSql}`)
        .bind(...usedWhereArgs)
        .first<{ total?: number }>();
      sqlTotal = Number(countRow?.total ?? 0);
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

    const needHtmlFallback = includeHtml && !hasHtmlRows && entryIds.length > 0;
    const hydrateStmts: D1PreparedStatement[] = [];
    const CHUNK = 80;
    let htmlChunkCount = 0;
    if (needHtmlFallback) {
      for (let i = 0; i < entryIds.length; i += CHUNK) {
        const chunk = entryIds.slice(i, i + CHUNK);
        const placeholders = chunk.map(() => "?").join(", ");
        hydrateStmts.push(
          session
            .prepare(
              `SELECT t.entry_id, t.locale, t.rendered_html FROM entry_translations t WHERE t.entry_id IN (${placeholders}) AND (t.locale = ? OR t.sort_order = 0)`,
            )
            .bind(...chunk, reqLocale),
        );
        htmlChunkCount++;
      }
    }

    const contribCounts: number[] = [];
    if (!contribsResolvedInRtt1) {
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
    }

    const fallbackHtmlByKey = new Map<string, string>();
    if (hydrateStmts.length > 0) {
      const rtt2Results =
        hydrateStmts.length === 1
          ? [await hydrateStmts[0]!.all()]
          : await session.batch(hydrateStmts);

      let hIdx = 0;
      for (let i = 0; i < htmlChunkCount; i++) {
        const hRes = rtt2Results[hIdx++];
        const rows = (hRes?.results ?? []) as Array<{
          entry_id: number;
          locale: string;
          rendered_html?: string;
        }>;
        for (const r of rows) {
          if (r.rendered_html) {
            fallbackHtmlByKey.set(`${r.entry_id}:${r.locale}`, r.rendered_html);
          }
        }
      }

      if (!contribsResolvedInRtt1) {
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
    }

    if (mediaUrls.length > 0) {
      for (const contrib of contributors) {
        if (contrib.afterBatch) {
          await contrib.afterBatch(session, { mediaUrls }, batchState);
        }
      }
    }

    const variantsByUrl: MediaVariantsLookup = batchState.variantsByUrl ?? new Map();
    const blurhashByUrl: MediaBlurHashLookup = batchState.blurhashByUrl ?? new Map();
    const tagsByEntry = batchState.tagsByEntry ?? new Map<number, TagDTO[]>();
    const categoryByEntry = batchState.categoryByEntry;
    const site = preloadedSite ?? parseSiteBatch(rawSiteResults, variantsByUrl);

    const htmlByEntryLocale = includeHtml ? new Map<string, string>() : undefined;
    const trByEntry = new Map<number, RawEntryLightTrRow[]>();
    for (const row of entryRows) {
      const isProtected = Boolean(row.password_hash);
      const list = sortEmbeddedTranslations(
        safeJson<RawEntryLightTrRow[]>(row._translations_json, []),
      );
      trByEntry.set(row.id, list);
      if (htmlByEntryLocale && !isProtected) {
        for (const tr of list) {
          const key = `${tr.entry_id}:${tr.locale}`;
          const html = hasHtmlRows ? tr.rendered_html : fallbackHtmlByKey.get(key);
          if (html) {
            htmlByEntryLocale.set(key, html);
          }
        }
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
          blurhashByUrl,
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
