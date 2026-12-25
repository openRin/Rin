import type { PublicSiteConfig, SupportedLocale } from "@openrin/contracts/lite";
import { DEFAULT_PUBLIC_SITE_CONFIG } from "@openrin/core";
import { chunkArray } from "@openrin/db";
import type { EntrySummaryDTO, EntryType, TagDTO } from "../contracts/index.ts";
import type { FastBatchContributor } from "./entry-rows.ts";
import * as rows from "./entry-rows.ts";
import * as shared from "./shared.ts";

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
} from "./entry-rows.ts";

type ContributorContext = Parameters<NonNullable<FastBatchContributor["buildStatements"]>>[1];

const PASSWORD_COLUMNS = {
  full: ", e.password_hash, e.password_hint",
  hash: ", e.password_hash, NULL AS password_hint",
  none: "",
};

const LOCALE_CTE = `WITH cfg AS (SELECT value_json FROM site_settings WHERE key = ? LIMIT 1),
  eff AS (SELECT CASE WHEN json_extract(value_json, '$.showUntranslatedInList') = 0
    AND COALESCE(json_extract(value_json, '$.defaultLocale'), json_extract(value_json, '$.enabledLocales[0]'), 'zh-CN') != ?
    THEN ? END AS strict_locale FROM cfg) `;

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
  const { preloadedSite, pagination, includeHtml } = options ?? {};
  const type = options?.type ?? "post";
  const contributors = options?.contributors ?? [];
  const ctx = {
    type,
    tagSlug: options?.tagSlug?.trim() || undefined,
    categorySlug: options?.categorySlug?.trim() || undefined,
    categoryIds: options?.categoryIds?.length ? options.categoryIds : undefined,
  };
  const session = shared.getReadSession(d1);
  const state: rows.FastBatchState = { extras: {} };

  interface ContributorGroup {
    contributor: FastBatchContributor;
    stmts: D1PreparedStatement[];
    count: number;
  }

  function appendContributors(statements: D1PreparedStatement[], page: ContributorContext) {
    const groups: ContributorGroup[] = contributors.map((contributor) => {
      const built = contributor.buildStatements?.(session, { ...page }) ?? [];
      statements.push(...built);
      return { contributor, stmts: built, count: built.length };
    });
    const parse = (results: D1Result<unknown>[], start: number) => {
      let cursor = start;
      for (const { contributor, count } of groups) {
        if (!count) continue;
        const used =
          contributor.parseResults?.(results, cursor, state, state.variantsByUrl, count) ?? count;
        cursor += used > 0 ? used : count;
      }
    };
    return { groups, parse };
  }

  async function runGroupsIsolated(groups: readonly ContributorGroup[]) {
    const groupResults = await Promise.all(
      groups.map(async ({ stmts }) => {
        if (!stmts.length) return null;
        try {
          return stmts.length === 1 ? [await stmts[0]!.all()] : await session.batch(stmts);
        } catch (err) {
          if (!shared.isMissingTableOnlyError(err)) throw err;
          console.warn(
            "[fast-reader] skipping contributor statements due to missing table:",
            err instanceof Error ? err.message : String(err),
          );
          return null;
        }
      }),
    );
    for (let i = 0; i < groups.length; i++) {
      const { contributor, count } = groups[i]!;
      const res = groupResults[i];
      if (!count || !res) continue;
      contributor.parseResults?.(res, 0, state, state.variantsByUrl, count);
    }
  }

  try {
    const plans = contributors.flatMap((plugin) => plugin.buildFilter?.(session, { ...ctx }) ?? []);
    const filters = plans.filter((plan) => plan.whereSql);
    const locale = pagination?.locale;
    const offset = Math.max(0, pagination?.offset ?? 0);
    const limit = Math.max(1, pagination?.limit ?? 500);
    const i18n = preloadedSite?.i18n;
    const cfgArgs: string[] = [];
    const whereArgs = [type, ...filters.flatMap((plan) => plan.whereArgs)];
    let prefix = "";
    let localeFilter = "";
    if (locale) {
      if (!i18n) {
        prefix = LOCALE_CTE;
        cfgArgs.push(shared.SETTING_KEYS.I18N_CONFIG, locale, locale);
        localeFilter =
          " AND ((SELECT strict_locale FROM eff) IS NULL OR t.locale = (SELECT strict_locale FROM eff))";
      } else if (!i18n.showUntranslatedInList && locale !== i18n.defaultLocale) {
        localeFilter = " AND t.locale = ?";
        whereArgs.push(locale);
      }
    }
    const where = [
      "e.type = ?",
      rows.PUBLIC_ENTRY_LISTED_SQL,
      ...filters.map((plan) => plan.whereSql),
      `EXISTS (SELECT 1 FROM entry_translations t WHERE t.entry_id = e.id${localeFilter})`,
    ].join(" AND ");
    const countSql = `${prefix}SELECT COUNT(*) AS total FROM entries e WHERE ${where}`;
    const pageBindArgs = [...cfgArgs, ...whereArgs, limit, offset];
    const canUseSubQuery = pageBindArgs.length <= 60;
    const htmlLocale = includeHtml ? (locale ?? i18n?.defaultLocale) : undefined;
    const mainArgs: (string | number)[] = [...cfgArgs];
    let htmlField = "";
    if (htmlLocale) {
      htmlField =
        ", 'rendered_html', CASE WHEN t.locale = ? OR t.sort_order = 0 THEN t.rendered_html ELSE '' END";
      mainArgs.push(htmlLocale);
    }
    mainArgs.push(...whereArgs, limit, offset);

    const siteStatements: D1PreparedStatement[] = [];
    if (!preloadedSite) shared.appendSiteBatch(session, siteStatements);
    let passwordMode: keyof typeof PASSWORD_COLUMNS = "full";
    let pinnedAt = true;
    let includePageContributors = canUseSubQuery && contributors.length > 0;
    let results: D1Result<unknown>[];
    let pageContributors: ReturnType<typeof appendContributors> | undefined;
    let isolatedPageContributors:
      | { subQuery: string; value: ReturnType<typeof appendContributors> }
      | undefined;
    let finalPageSubQuery = "";
    // Each retry removes one schema capability or isolates failing plugin statements.
    for (;;) {
      const order = `e.pinned DESC, ${pinnedAt ? "e.pinned_at DESC, " : ""}e.published_at DESC, e.id DESC`;
      const page = `WHERE ${where} ORDER BY ${order} LIMIT ? OFFSET ?`;
      finalPageSubQuery = `${prefix}SELECT e.id FROM entries e ${page}`;
      const mainSql = `${prefix}SELECT e.id, e.slug, e.type, e.status, e.pinned, e.listed, e.cover_image${PASSWORD_COLUMNS[passwordMode]},
        e.published_at, e.updated_at, e.author_id, u.username, u.display_name, u.avatar_url,
        (SELECT json_group_array(json_object('entry_id', t.entry_id, 'locale', t.locale, 'title', t.title,
          'summary', t.summary, 'ai_summary', t.ai_summary,
          'excerpt_text', CASE WHEN TRIM(COALESCE(t.summary, '')) = '' THEN SUBSTR(COALESCE(t.plain_text, ''), 1, 480) ELSE '' END,
          'plain_len', COALESCE(LENGTH(t.plain_text), 0), 'plain_bytes', COALESCE(LENGTH(CAST(t.plain_text AS BLOB)), 0),
          'sort_order', t.sort_order, 'id', t.id${htmlField})) FROM entry_translations t WHERE t.entry_id = e.id) AS _translations_json
        FROM entries e LEFT JOIN users u ON e.author_id = u.id ${page}`;
      const statements = [
        ...siteStatements,
        session.prepare(mainSql).bind(...mainArgs),
        session.prepare(countSql).bind(...cfgArgs, ...whereArgs),
        ...plans.flatMap((plan) => plan.rtt1Statements ?? []),
      ];
      pageContributors = includePageContributors
        ? appendContributors(statements, { ...ctx, pageSubQuery: finalPageSubQuery, pageBindArgs })
        : undefined;
      try {
        results = await session.batch(statements);
        break;
      } catch (error) {
        if (passwordMode !== "none" && rows.isMissingPasswordColumnError(error)) {
          passwordMode = "none";
        } else if (passwordMode === "full" && rows.isMissingPasswordHintColumnError(error)) {
          passwordMode = "hash";
        } else if (pinnedAt && rows.isMissingPinnedAtColumnError(error)) {
          pinnedAt = false;
        } else if (
          includePageContributors &&
          pageContributors?.groups.some((group) => group.count > 0) &&
          shared.isMissingTableOnlyError(error)
        ) {
          isolatedPageContributors = { subQuery: finalPageSubQuery, value: pageContributors };
          includePageContributors = false;
        } else throw error;
      }
    }

    let cursor = siteStatements.length;
    const siteResults = results.slice(0, cursor);
    const rawSite = preloadedSite ?? shared.parseSiteBatch(siteResults);
    const entryRows = (results[cursor++]?.results ?? []) as rows.RawEntryListRow[];
    const count = results[cursor++]?.results?.[0] as { total?: number } | undefined;
    const sqlTotal =
      entryRows.length === 0 && offset === 0 ? 0 : Number(count?.total ?? entryRows.length);
    for (const plan of plans) {
      const size = plan.rtt1Statements?.length;
      if (size) cursor += plan.parseRtt1?.(results, cursor, state) ?? size;
    }
    if (pageContributors) {
      pageContributors.parse(results, cursor);
    } else if (canUseSubQuery && contributors.length > 0 && isolatedPageContributors) {
      const fallbackContributors =
        isolatedPageContributors.subQuery === finalPageSubQuery
          ? isolatedPageContributors.value
          : appendContributors([], { ...ctx, pageSubQuery: finalPageSubQuery, pageBindArgs });
      await runGroupsIsolated(fallbackContributors.groups);
    }

    const entryIds = entryRows.map((row) => row.id);
    const mediaUrls = [
      ...(preloadedSite ? [] : [rawSite.siteAvatar, rawSite.siteFavicon]),
      ...entryRows.flatMap((row) => [row.cover_image, row.avatar_url]),
    ].filter((url): url is string => Boolean(url));
    const htmlStmts: D1PreparedStatement[] = [];
    if (includeHtml && !htmlLocale) {
      for (const chunk of chunkArray(entryIds, 80)) {
        const ids = chunk.map(() => "?").join(", ");
        const sql = `SELECT entry_id, locale, rendered_html FROM entry_translations WHERE entry_id IN (${ids}) AND (locale = ? OR sort_order = 0)`;
        htmlStmts.push(session.prepare(sql).bind(...chunk, rawSite.i18n.defaultLocale));
      }
    }
    const htmlChunks = htmlStmts.length;
    const hydrate = [...htmlStmts];
    const deferredContributors = canUseSubQuery
      ? undefined
      : appendContributors(hydrate, { ...ctx, entryIds, mediaUrls });
    const fallback = new Map<string, string>();
    const collectHtml = (htmlResults: D1Result<unknown>[]) => {
      for (const result of htmlResults) {
        for (const tr of (result?.results ?? []) as rows.RawEntryLightTrRow[]) {
          if (tr.rendered_html) fallback.set(`${tr.entry_id}:${tr.locale}`, tr.rendered_html);
        }
      }
    };
    if (hydrate.length) {
      try {
        const extra =
          hydrate.length === 1 ? [await hydrate[0]!.all()] : await session.batch(hydrate);
        collectHtml(extra.slice(0, htmlChunks));
        deferredContributors?.parse(extra, htmlChunks);
      } catch (err) {
        if (
          !deferredContributors?.groups.some((group) => group.count > 0) ||
          !shared.isMissingTableOnlyError(err)
        ) {
          throw err;
        }
        if (htmlChunks > 0) {
          const htmlResults =
            htmlChunks === 1 ? [await htmlStmts[0]!.all()] : await session.batch(htmlStmts);
          collectHtml(htmlResults);
        }
        await runGroupsIsolated(deferredContributors.groups);
      }
    }
    if (mediaUrls.length) {
      await Promise.all(
        contributors.map((plugin) => plugin.afterBatch?.(session, { mediaUrls }, state)),
      );
    }

    const htmlByEntryLocale = includeHtml ? new Map<string, string>() : undefined;
    const trByEntry = new Map<number, rows.RawEntryLightTrRow[]>();
    for (const row of entryRows) {
      const isProtected = Boolean(row.password_hash);
      const list = shared.safeJson<rows.RawEntryLightTrRow[]>(row._translations_json, []);
      trByEntry.set(row.id, rows.sortEmbeddedTranslations(list));
      if (htmlByEntryLocale && !isProtected) {
        for (const tr of list) {
          const key = `${tr.entry_id}:${tr.locale}`;
          const html = htmlLocale ? tr.rendered_html : fallback.get(key);
          if (html) htmlByEntryLocale.set(key, html);
        }
      }
    }

    const { variantsByUrl = new Map(), tagsByEntry = new Map(), categoryByEntry } = state;
    const site = preloadedSite ?? shared.parseSiteBatch(siteResults, variantsByUrl);
    return {
      site,
      tag: state.matchedTag ?? null,
      extras: state.extras,
      ...(htmlByEntryLocale ? { htmlByEntryLocale } : {}),
      mapEntries: (locale, pageOverride) =>
        rows.mapEntrySummaryRows({
          entryRows,
          trByEntry,
          tagsByEntry,
          categoryByEntry,
          pluginMetaByEntry: state.pluginMetaByEntry,
          variantsByUrl,
          blurhashByUrl: state.blurhashByUrl,
          site,
          locale,
          sqlTotal,
          sqlPaginationLocale: pagination?.locale,
          pageOverride,
        }),
    };
  } catch (err) {
    if (!shared.isMissingTableError(err)) throw err;
    return {
      site: preloadedSite ?? DEFAULT_PUBLIC_SITE_CONFIG,
      tag: null,
      missingTables: true,
      mapEntries: () => ({ items: [], total: 0 }),
    };
  }
}
