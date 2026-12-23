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
  isMissingAllowRawHtmlColumnError,
  isMissingPasswordColumnError,
  isMissingPasswordHintColumnError,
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
  SETTING_KEYS,
  SITE_BATCH_STMT_COUNT,
  safeJson,
} from "./shared.ts";

export {
  type FastBatchContributor,
  type FastBatchFilterPlan,
  type FastBatchState,
  formatAutoExcerpt,
  isMissingAllowRawHtmlColumnError,
  isMissingPasswordColumnError,
  isMissingPasswordHintColumnError,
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
  missingTables?: boolean;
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

    const useCfgCte = Boolean(!preloadedSite && sqlPagination?.locale);
    const initialHideLocale =
      preloadedSite &&
      sqlPagination?.locale &&
      !preloadedSite.i18n.showUntranslatedInList &&
      sqlPagination.locale !== preloadedSite.i18n.defaultLocale
        ? sqlPagination.locale
        : null;

    const baseWhereParts = ["e.type = ?", PUBLIC_ENTRY_LISTED_SQL];
    const baseWhereArgs: (string | number)[] = [type];
    for (const plan of filterPlans) {
      if (plan.whereSql) {
        baseWhereParts.push(plan.whereSql);
        baseWhereArgs.push(...plan.whereArgs);
      }
    }

    const cfgCteBody = useCfgCte
      ? "cfg AS (SELECT json_extract(value_json, '$.defaultLocale') AS default_loc, json_extract(value_json, '$.enabledLocales[0]') AS first_loc, json_extract(value_json, '$.showUntranslatedInList') AS show_untranslated FROM site_settings WHERE key = ? LIMIT 1), eff AS (SELECT CASE WHEN COALESCE((SELECT show_untranslated FROM cfg), 1) = 0 AND COALESCE((SELECT default_loc FROM cfg), (SELECT first_loc FROM cfg), 'zh-CN') != ? THEN ? ELSE NULL END AS strict_locale)"
      : "";
    const cfgBindArgs: (string | number)[] = useCfgCte
      ? [SETTING_KEYS.I18N_CONFIG, sqlPagination!.locale!, sqlPagination!.locale!]
      : [];
    const cfgExistsClause =
      "EXISTS (SELECT 1 FROM entry_translations t_any WHERE t_any.entry_id = e.id AND ((SELECT strict_locale FROM eff) IS NULL OR t_any.locale = (SELECT strict_locale FROM eff)))";

    const builtInit = useCfgCte
      ? {
          whereSql: [...baseWhereParts, cfgExistsClause].join(" AND "),
          whereArgs: [...baseWhereArgs],
        }
      : buildPublishedWhereAndArgs(type, filterPlans, initialHideLocale);
    const { whereSql: initWhereSql, whereArgs: initWhereArgs } = builtInit;

    const buildOrderSql = (prefix: string, includePinnedAtCol: boolean) =>
      includePinnedAtCol
        ? `${prefix}pinned DESC, ${prefix}pinned_at DESC, ${prefix}published_at DESC, ${prefix}id DESC`
        : `${prefix}pinned DESC, ${prefix}published_at DESC, ${prefix}id DESC`;

    const buildEntriesWithTrSql = (
      whereSql: string,
      includePasswordHash: boolean,
      includePasswordHint: boolean,
      includePinnedAtCol: boolean,
      withHtml: boolean,
      withCfgCte: boolean,
    ): string => {
      const passwordCols = includePasswordHash
        ? includePasswordHint
          ? ", e.password_hash, e.password_hint"
          : ", e.password_hash, NULL AS password_hint"
        : "";
      const pinnedAtCol = includePinnedAtCol ? ", e.pinned_at" : "";
      const htmlField = withHtml
        ? ", 'rendered_html', CASE WHEN t.locale = ? OR t.sort_order = 0 THEN t.rendered_html ELSE '' END"
        : "";
      const ctePrefix = withCfgCte ? `${cfgCteBody}, ` : "";
      return `WITH ${ctePrefix}page_entries AS (SELECT e.id, e.slug, e.type, e.status, e.pinned${pinnedAtCol}, e.listed, e.cover_image${passwordCols}, e.published_at, e.updated_at, e.author_id, u.username, u.display_name, u.avatar_url FROM entries e LEFT JOIN users u ON e.author_id = u.id WHERE ${whereSql} ORDER BY ${buildOrderSql("e.", includePinnedAtCol)} LIMIT ? OFFSET ?) SELECT pe.*, COALESCE((SELECT json_group_array(json_object('entry_id', t.entry_id, 'locale', t.locale, 'title', t.title, 'summary', t.summary, 'ai_summary', t.ai_summary, 'excerpt_text', CASE WHEN TRIM(COALESCE(t.summary, '')) = '' THEN SUBSTR(COALESCE(t.plain_text, ''), 1, 480) ELSE '' END, 'plain_len', COALESCE(LENGTH(t.plain_text), 0), 'plain_bytes', COALESCE(LENGTH(CAST(t.plain_text AS BLOB)), 0), 'sort_order', t.sort_order, 'id', t.id${htmlField})) FROM entry_translations t WHERE t.entry_id = pe.id), '[]') AS _translations_json FROM page_entries pe ORDER BY ${buildOrderSql("pe.", includePinnedAtCol)}`;
    };

    const buildCountSql = (whereSql: string, withCfgCte: boolean): string =>
      withCfgCte
        ? `WITH ${cfgCteBody} SELECT COUNT(*) AS total FROM entries e WHERE ${whereSql}`
        : `SELECT COUNT(*) AS total FROM entries e WHERE ${whereSql}`;

    const buildInitPageSubQuery = (includePinnedAtCol: boolean) => {
      const ctePrefix = useCfgCte ? `WITH ${cfgCteBody} ` : "";
      return `${ctePrefix}SELECT e.id FROM entries e WHERE ${initWhereSql} ORDER BY ${buildOrderSql("e.", includePinnedAtCol)} LIMIT ? OFFSET ?`;
    };
    const initPageBindArgs: (string | number)[] = [...cfgBindArgs, ...initWhereArgs, limit, offset];
    const canUseSubQuery = initPageBindArgs.length <= 60;
    const initHtmlLocale = sqlPagination?.locale ?? preloadedSite?.i18n.defaultLocale ?? null;
    const includeHtmlInRtt1 = includeHtml && initHtmlLocale !== null;

    const buildRtt1Stmts = (
      includePasswordHash: boolean,
      includePasswordHint: boolean,
      includePinnedAtCol: boolean,
    ): { stmts: D1PreparedStatement[]; rtt1ContribCounts: number[] } => {
      const stmts: D1PreparedStatement[] = [];
      if (!preloadedSite) appendSiteBatch(session, stmts);
      const mainBind: (string | number)[] = includeHtmlInRtt1
        ? [...cfgBindArgs, ...initWhereArgs, limit, offset, initHtmlLocale]
        : [...cfgBindArgs, ...initWhereArgs, limit, offset];
      stmts.push(
        session
          .prepare(
            buildEntriesWithTrSql(
              initWhereSql,
              includePasswordHash,
              includePasswordHint,
              includePinnedAtCol,
              includeHtmlInRtt1,
              useCfgCte,
            ),
          )
          .bind(...mainBind),
      );
      stmts.push(
        session
          .prepare(buildCountSql(initWhereSql, useCfgCte))
          .bind(...cfgBindArgs, ...initWhereArgs),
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

    let hasPasswordHash = true;
    let hasPasswordHint = true;
    let hasPinnedAtCol = true;
    let builtRtt1 = buildRtt1Stmts(true, true, true);
    let rtt1Results: D1Result<unknown>[] = [];
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        rtt1Results = await session.batch(builtRtt1.stmts);
        break;
      } catch (err) {
        if (hasPasswordHash && isMissingPasswordColumnError(err)) {
          hasPasswordHash = false;
          hasPasswordHint = false;
        } else if (hasPasswordHint && isMissingPasswordHintColumnError(err)) {
          hasPasswordHint = false;
        } else if (hasPinnedAtCol && isMissingPinnedAtColumnError(err)) {
          hasPinnedAtCol = false;
        } else {
          throw err;
        }
        builtRtt1 = buildRtt1Stmts(hasPasswordHash, hasPasswordHint, hasPinnedAtCol);
      }
    }
    const rawSiteResults = preloadedSite ? [] : rtt1Results.slice(0, SITE_BATCH_STMT_COUNT);
    let rtt1Offset = preloadedSite ? 0 : SITE_BATCH_STMT_COUNT;
    const rawSite = preloadedSite ?? parseSiteBatch(rawSiteResults);
    const reqLocale = sqlPagination?.locale ?? rawSite.i18n.defaultLocale;

    const entryRows = (rtt1Results[rtt1Offset++]?.results ?? []) as RawEntryListRow[];
    const countResult = rtt1Results[rtt1Offset++];
    let sqlTotal = Number(
      (countResult?.results?.[0] as { total?: number } | undefined)?.total ?? entryRows.length,
    );
    const hasHtmlRows = includeHtmlInRtt1;
    const contribsResolvedInRtt1 = canUseSubQuery;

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

    if (entryRows.length === 0 && offset === 0) {
      sqlTotal = 0;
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
      const afterPromises: Promise<void>[] = [];
      for (const contrib of contributors) {
        if (contrib.afterBatch) {
          afterPromises.push(contrib.afterBatch(session, { mediaUrls }, batchState));
        }
      }
      if (afterPromises.length > 0) {
        await Promise.all(afterPromises);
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
          pluginMetaByEntry: batchState.pluginMetaByEntry,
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
      missingTables: true,
      mapEntries: () => ({ items: [], total: 0 }),
    };
  }
}
