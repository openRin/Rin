import {
  type MediaVariantsLookup,
  type PublicSiteConfig,
  type RenderMode,
  rewriteResponsiveImagesInHtml,
  type SupportedLocale,
  type TocItem,
} from "@openrin/contracts/lite";
import { DEFAULT_PUBLIC_SITE_CONFIG } from "@openrin/core";
import type * as blog from "../contracts/index.ts";
import {
  buildEntryPath,
  getPostPermalinkFormatFromSite,
  type PostPermalinkFormat,
} from "../permalink.ts";
import * as rows from "./entry-rows.ts";
import * as shared from "./shared.ts";

interface Translation extends rows.RawEntryLightTrRow {
  locale: SupportedLocale;
  content_md?: string;
  rendered_html: string;
  toc_json: string | null;
  features_json: string | null;
  render_version: number | null;
  render_mode: RenderMode;
}

const PASSWORD_COLUMNS = {
  full: ", e.password_hash, e.password_hint",
  hash: ", e.password_hash, NULL AS password_hint",
  none: "",
};

function buildLookup(slug: string, type?: blog.EntryType, preloadedFormat?: PostPermalinkFormat) {
  const id = Number(slug);
  const numeric = /^[1-9]\d*$/.test(slug) && Number.isSafeInteger(id);
  const match = numeric ? "(e.slug = ? OR e.id = ?)" : "e.slug = ?";
  const bindArgs: (string | number)[] = numeric ? [slug, id] : [slug];
  let lookup = `WHERE ${match} AND ${rows.PUBLIC_ENTRY_VIEWABLE_SQL}`;
  if (type) {
    lookup += " AND e.type = ?";
    bindArgs.push(type);
  }
  if (numeric) {
    const order = shared.buildNumericEntryOrderSql(slug, id, { preloadedFormat, type });
    lookup += ` ${order.orderSql}`;
    bindArgs.push(...order.bindArgs);
  }
  return { lookup: `${lookup} LIMIT 1`, bindArgs };
}

function translationSql(includeContentMd: boolean, locale?: SupportedLocale) {
  const columns = includeContentMd ? ["content_md", "rendered_html"] : ["rendered_html"];
  const bodies = columns.map((column) => {
    if (!locale) return `'${column}', t.${column}`;
    return `'${column}', CASE WHEN t.locale = ? OR t.id = (
      SELECT d.id FROM entry_translations d WHERE d.entry_id = e.id
      ORDER BY d.sort_order, d.id LIMIT 1) THEN t.${column} ELSE '' END`;
  });
  const sql = `(SELECT json_group_array(json_object(
    'entry_id', t.entry_id, 'locale', t.locale, 'title', t.title,
    'summary', t.summary, 'ai_summary', t.ai_summary, ${bodies.join(", ")},
    'toc_json', t.toc_json, 'features_json', t.features_json,
    'render_version', t.render_version, 'render_mode', t.render_mode,
    'plain_len', COALESCE(LENGTH(t.plain_text), 0),
    'plain_bytes', COALESCE(LENGTH(CAST(t.plain_text AS BLOB)), 0),
    'sort_order', t.sort_order, 'id', t.id))
    FROM entry_translations t WHERE t.entry_id = e.id) AS _translations_json`;
  return { sql, localeArgs: locale ? columns.map(() => locale) : [] };
}

export async function fetchEntryPageFast(
  d1: D1Database,
  slug: string,
  preloadedSite?: PublicSiteConfig,
  options: {
    type?: blog.EntryType;
    contributors?: readonly rows.FastBatchContributor[];
    includeContentMd?: boolean;
    locale?: SupportedLocale;
  } = {},
): Promise<{
  site: PublicSiteConfig;
  extras?: Record<string, unknown>;
  buildEntry: (locale: SupportedLocale) => {
    entry: blog.EntryDetailDTO;
    stats: blog.EntryStatsDTO;
    comments: blog.CommentDTO[];
    extras?: Record<string, unknown>;
  } | null;
}> {
  const { type, contributors = [], includeContentMd = true, locale } = options;
  const session = shared.getReadSession(d1);
  const preloadedFormat = preloadedSite ? getPostPermalinkFormatFromSite(preloadedSite) : undefined;
  const { lookup, bindArgs } = buildLookup(slug, type, preloadedFormat);
  const subQuery = `(SELECT e.id FROM entries e ${lookup})`;
  const { sql: translationsSql, localeArgs } = translationSql(includeContentMd, locale);
  const mainArgs = [...localeArgs, ...bindArgs];

  try {
    const siteStatements: D1PreparedStatement[] = [];
    if (!preloadedSite) shared.appendSiteBatch(session, siteStatements);
    const extraStatements: D1PreparedStatement[] = [];
    const groups = contributors.map((plugin) => {
      const offset = siteStatements.length + 1 + extraStatements.length;
      const built =
        plugin.buildStatements?.(session, { type: type ?? "post", subQuery, bindArgs }) ?? [];
      extraStatements.push(...built);
      return { plugin, offset, count: built.length, stmts: built };
    });

    let passwordMode: keyof typeof PASSWORD_COLUMNS = "full";
    let rawHtmlColumn = ", e.allow_raw_html";
    let includeContributors = extraStatements.length > 0;
    let results: D1Result<unknown>[];
    // Each retry removes one unavailable column or isolates failing plugin statements.
    // Only a missing hash disables protection.
    for (;;) {
      const mainSql = `SELECT e.id, e.slug, e.type, e.status, e.pinned, e.listed${rawHtmlColumn},
        e.cover_image${PASSWORD_COLUMNS[passwordMode]}, e.published_at, e.updated_at,
        e.author_id, u.username, u.display_name, u.avatar_url, ${translationsSql}
        FROM entries e LEFT JOIN users u ON e.author_id = u.id ${lookup}`;
      const main = session.prepare(mainSql).bind(...mainArgs);
      try {
        results = await session.batch(
          includeContributors
            ? [...siteStatements, main, ...extraStatements]
            : [...siteStatements, main],
        );
        break;
      } catch (error) {
        if (rawHtmlColumn && rows.isMissingAllowRawHtmlColumnError(error)) {
          rawHtmlColumn = "";
        } else if (passwordMode === "full" && rows.isMissingPasswordHintColumnError(error)) {
          passwordMode = "hash";
        } else if (passwordMode !== "none" && rows.isMissingPasswordColumnError(error)) {
          passwordMode = "none";
        } else if (
          includeContributors &&
          (shared.isMissingTableOnlyError(error) || rows.isMissingPasswordColumnError(error))
        ) {
          includeContributors = false;
        } else throw error;
      }
    }

    const isolatedGroupResults =
      extraStatements.length > 0 && !includeContributors
        ? await Promise.all(
            groups.map(async ({ stmts }) => {
              if (!stmts.length) return null;
              try {
                return stmts.length === 1 ? [await stmts[0]!.all()] : await session.batch(stmts);
              } catch (err) {
                if (
                  !shared.isMissingTableOnlyError(err) &&
                  !rows.isMissingPasswordColumnError(err)
                ) {
                  throw err;
                }
                console.warn(
                  "[fast-reader] skipping contributor statements due to missing schema:",
                  err instanceof Error ? err.message : String(err),
                );
                return null;
              }
            }),
          )
        : null;

    const row = results[siteStatements.length]?.results?.[0] as rows.RawEntryListRow | undefined;
    const translations = rows.sortEmbeddedTranslations(
      shared.safeJson<Translation[]>(row?._translations_json, []),
    );
    const isProtected = Boolean(row?.password_hash);
    const allowRawHtml = Boolean(row?.allow_raw_html);
    const rewriteImages = !isProtected && !allowRawHtml;
    const rawSite = preloadedSite ?? shared.parseSiteBatch(results);
    const mediaUrls = [
      ...(preloadedSite ? [] : [rawSite.siteAvatar, rawSite.siteFavicon]),
      row?.cover_image,
      row?.avatar_url,
      ...(rewriteImages
        ? translations.flatMap((t) => shared.extractImageUrlsFromHtml(t.rendered_html))
        : []),
    ].filter((url): url is string => Boolean(url));
    const state: rows.FastBatchState = { extras: {} };
    if (row?.id) state.entryId = row.id;
    await shared.runContributorsAfterBatch(contributors, session, { mediaUrls }, state);
    const variantsByUrl: MediaVariantsLookup = state.variantsByUrl ?? new Map();
    const { blurhashByUrl } = state;
    const site = preloadedSite ?? shared.parseSiteBatch(results, variantsByUrl);
    const blurhashEnabled = site.blurhashEnabled !== false;
    for (let i = 0; i < groups.length; i++) {
      const { plugin, offset, count } = groups[i]!;
      if (!count) continue;
      if (isolatedGroupResults) {
        const groupResults = isolatedGroupResults[i];
        if (groupResults) plugin.parseResults?.(groupResults, 0, state, variantsByUrl, count);
      } else {
        plugin.parseResults?.(results, offset, state, variantsByUrl, count);
      }
    }

    return {
      site,
      extras: state.extras,
      buildEntry(requestedLocale) {
        const chosen = translations.find((t) => t.locale === requestedLocale) ?? translations[0];
        if (!row || !chosen) return null;
        const body: Partial<Translation> = isProtected ? {} : chosen;
        const { plain_len: chars = 0, plain_bytes: bytes = 0, rendered_html: html = "" } = body;
        const identity = {
          id: row.id,
          slug: row.slug,
          type: row.type as blog.EntryType,
          publishedAt: row.published_at ?? null,
          updatedAt: row.updated_at,
        };
        const entry: blog.EntryDetailDTO = {
          ...identity,
          path: buildEntryPath(identity, getPostPermalinkFormatFromSite(site)),
          status: row.status as blog.EntryStatus,
          pinned: Boolean(row.pinned),
          listed: Boolean(row.listed),
          coverImage: shared.resolveVariantUrlOrOriginal(row.cover_image, "lg", variantsByUrl),
          coverBlurhash: rows.resolveCoverBlurhash(row.cover_image, blurhashByUrl, blurhashEnabled),
          author: {
            id: row.author_id,
            username: row.username ?? "unknown",
            displayName: row.display_name ?? "Unknown",
            avatarUrl: shared.resolveVariantUrlOrOriginal(row.avatar_url, "xs", variantsByUrl),
          },
          tags: state.entryTags ?? [],
          ...(state.entryCategory !== undefined ? { category: state.entryCategory } : {}),
          locale: chosen.locale,
          requestedLocale,
          isFallbackLocale: chosen.locale !== requestedLocale,
          availableLocales: translations.map((t) => t.locale),
          title: chosen.title,
          renderVersion: Number(chosen.render_version ?? 1),
          renderMode: chosen.render_mode,
          ...(allowRawHtml ? { allowRawHtml } : {}),
          isProtected,
          passwordHint: isProtected ? (row.password_hint ?? null) : null,
          summary: body.summary ?? "",
          aiSummary: body.ai_summary ?? null,
          readingTimeMinutes: isProtected
            ? 0
            : shared.estimateReadingMinutesFromLengths(Number(chars), Number(bytes)),
          contentMd: includeContentMd ? (body.content_md ?? "") : "",
          renderedHtml: rewriteImages
            ? rewriteResponsiveImagesInHtml(html, "lg", variantsByUrl, {
                blurhashLookup: blurhashByUrl,
                blurhashEnabled,
              })
            : html,
          toc: shared.safeJson<TocItem[]>(body.toc_json, []),
          features: shared.safeJson(body.features_json, {
            hasCode: false,
            hasMath: false,
            hasMermaid: false,
            hasImages: false,
          }),
        };
        if (!isProtected) {
          const meta = { ...state.pluginMetaByEntry?.get(row.id), ...state.entryPluginMeta };
          if (Object.keys(meta).length) entry.pluginMeta = meta;
        }
        const stats = state.stats ?? { entryId: row.id, pv: 0, uv: 0 };
        return {
          entry,
          stats,
          comments: isProtected ? [] : (state.comments ?? []),
          extras: isProtected ? {} : state.extras,
        };
      },
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // Optional columns are stripped in the retry loop above; only missing tables fall back to 404.
    if (!/no such table/i.test(message)) throw error;
    return { site: preloadedSite ?? DEFAULT_PUBLIC_SITE_CONFIG, buildEntry: () => null };
  }
}
