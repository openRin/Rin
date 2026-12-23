import type {
  EntryFeatures,
  MediaBlurHashLookup,
  MediaVariantsLookup,
  PublicSiteConfig,
  RenderMode,
  SupportedLocale,
  TocItem,
} from "@openrin/contracts/lite";
import { rewriteResponsiveImagesInHtml } from "@openrin/contracts/lite";
import { DEFAULT_PUBLIC_SITE_CONFIG } from "@openrin/core";
import type {
  CommentDTO,
  EntryDetailDTO,
  EntryStatsDTO,
  EntryStatus,
  EntryType,
} from "../contracts/index.ts";
import { buildEntryPath, getPostPermalinkFormatFromSite } from "../permalink.ts";
import {
  type FastBatchContributor,
  type FastBatchState,
  isMissingAllowRawHtmlColumnError,
  isMissingPasswordColumnError,
  isMissingPasswordHintColumnError,
  PUBLIC_ENTRY_VIEWABLE_SQL,
  type RawEntryListRow,
} from "./entries.ts";
import { resolveCoverBlurhash, sortEmbeddedTranslations } from "./entry-rows.ts";
import {
  appendSiteBatch,
  estimateReadingMinutesFromLengths,
  extractImageUrlsFromHtml,
  getReadSession,
  isMissingTableError,
  parseSiteBatch,
  resolveVariantUrlOrOriginal,
  SITE_BATCH_STMT_COUNT,
  safeJson,
} from "./shared.ts";

interface RawEntryDetailTrRow {
  entry_id: number;
  locale: string;
  title: string;
  summary: string;
  ai_summary: string | null;
  content_md?: string;
  rendered_html: string;
  toc_json: string | null;
  features_json: string | null;
  render_version: number | null;
  render_mode: string;
  plain_len?: number;
  plain_bytes?: number;
  sort_order?: number;
  id?: number;
}

const DEFAULT_FEATURES: EntryFeatures = {
  hasCode: false,
  hasMath: false,
  hasMermaid: false,
  hasImages: false,
};

export async function fetchEntryPageFast(
  d1: D1Database,
  slug: string,
  preloadedSite?: PublicSiteConfig,
  options?: {
    type?: "post" | "page";
    contributors?: readonly FastBatchContributor[];
    includeContentMd?: boolean;
    locale?: SupportedLocale;
  },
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
  const includeContentMd = options?.includeContentMd !== false;
  const gateLocale = options?.locale;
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

  const isActiveOrDefaultExpr =
    "(t.locale = ? OR t.id = (SELECT t_def.id FROM entry_translations t_def WHERE t_def.entry_id = e.id ORDER BY t_def.sort_order ASC, t_def.id ASC LIMIT 1))";
  const contentMdField = includeContentMd
    ? gateLocale
      ? `, 'content_md', CASE WHEN ${isActiveOrDefaultExpr} THEN t.content_md ELSE '' END`
      : ", 'content_md', t.content_md"
    : "";
  const renderedHtmlField = gateLocale
    ? `'rendered_html', CASE WHEN ${isActiveOrDefaultExpr} THEN t.rendered_html ELSE '' END`
    : "'rendered_html', t.rendered_html";
  const trLocaleBind: string[] = gateLocale
    ? includeContentMd
      ? [gateLocale, gateLocale]
      : [gateLocale]
    : [];
  const trJsonExpr = `COALESCE((SELECT json_group_array(json_object('entry_id', t.entry_id, 'locale', t.locale, 'title', t.title, 'summary', t.summary, 'ai_summary', t.ai_summary${contentMdField}, ${renderedHtmlField}, 'toc_json', t.toc_json, 'features_json', t.features_json, 'render_version', t.render_version, 'render_mode', t.render_mode, 'plain_len', COALESCE(LENGTH(t.plain_text), 0), 'plain_bytes', COALESCE(LENGTH(CAST(t.plain_text AS BLOB)), 0), 'sort_order', t.sort_order, 'id', t.id)) FROM entry_translations t WHERE t.entry_id = e.id), '[]') AS _translations_json`;

  const buildStmts = (
    includePasswordHash: boolean,
    includePasswordHint: boolean,
    includeAllowRawHtml: boolean,
  ): { stmts: D1PreparedStatement[]; contribCounts: number[] } => {
    const passwordCols = includePasswordHash
      ? includePasswordHint
        ? ", e.password_hash, e.password_hint"
        : ", e.password_hash, NULL AS password_hint"
      : "";
    const rawHtmlCol = includeAllowRawHtml ? ", e.allow_raw_html" : "";
    const stmts: D1PreparedStatement[] = [];
    if (!preloadedSite) appendSiteBatch(session, stmts);
    stmts.push(
      session
        .prepare(
          isNumericLookup
            ? `SELECT e.id, e.slug, e.type, e.status, e.pinned, e.listed${rawHtmlCol}, e.cover_image${passwordCols}, e.published_at, e.updated_at, e.author_id, u.username, u.display_name, u.avatar_url, ${trJsonExpr} FROM entries e LEFT JOIN users u ON e.author_id = u.id WHERE (e.slug = ? OR e.id = ?) AND ${PUBLIC_ENTRY_VIEWABLE_SQL}${typeClause} ORDER BY CASE WHEN e.slug = ? THEN 0 ELSE 1 END LIMIT 1`
            : `SELECT e.id, e.slug, e.type, e.status, e.pinned, e.listed${rawHtmlCol}, e.cover_image${passwordCols}, e.published_at, e.updated_at, e.author_id, u.username, u.display_name, u.avatar_url, ${trJsonExpr} FROM entries e LEFT JOIN users u ON e.author_id = u.id WHERE e.slug = ? AND ${PUBLIC_ENTRY_VIEWABLE_SQL}${typeClause} LIMIT 1`,
        )
        .bind(...trLocaleBind, ...bindArgs),
    );
    const contribCounts: number[] = [];
    for (const contrib of contributors) {
      const cStmts =
        contrib.buildStatements?.(session, {
          type: options?.type ?? "post",
          subQuery,
          bindArgs,
        }) ?? [];
      contribCounts.push(cStmts.length);
      stmts.push(...cStmts);
    }
    return { stmts, contribCounts };
  };

  try {
    let hasPasswordHash = true;
    let hasPasswordHint = true;
    let hasAllowRawHtml = true;
    let built = buildStmts(true, true, true);
    let results: D1Result<unknown>[] = [];
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        results = await session.batch(built.stmts);
        break;
      } catch (err) {
        if (hasAllowRawHtml && isMissingAllowRawHtmlColumnError(err)) {
          hasAllowRawHtml = false;
        } else if (hasPasswordHash && isMissingPasswordColumnError(err)) {
          hasPasswordHash = false;
          hasPasswordHint = false;
        } else if (hasPasswordHint && isMissingPasswordHintColumnError(err)) {
          hasPasswordHint = false;
        } else {
          throw err;
        }
        built = buildStmts(hasPasswordHash, hasPasswordHint, hasAllowRawHtml);
      }
    }
    const { contribCounts } = built;
    let idx = preloadedSite ? 0 : SITE_BATCH_STMT_COUNT;
    const rawSite = preloadedSite ?? parseSiteBatch(results);
    const entryRow = (results[idx++]?.results?.[0] ?? null) as RawEntryListRow | null;
    const trRows = entryRow
      ? sortEmbeddedTranslations(safeJson<RawEntryDetailTrRow[]>(entryRow._translations_json, []))
      : [];
    const isProtectedEntry = Boolean(entryRow?.password_hash);
    const isRawHtmlEntry = Boolean(entryRow?.allow_raw_html);

    const mediaUrls: Array<string | null | undefined> = preloadedSite
      ? []
      : [rawSite.siteAvatar, rawSite.siteFavicon];
    if (entryRow) {
      mediaUrls.push(entryRow.cover_image, entryRow.avatar_url);
    }
    if (!isProtectedEntry && !isRawHtmlEntry) {
      for (const tr of trRows) {
        if (tr.rendered_html) {
          mediaUrls.push(...extractImageUrlsFromHtml(tr.rendered_html));
        }
      }
    }

    const batchState: FastBatchState = {
      ...(entryRow?.id ? { entryId: entryRow.id } : {}),
      extras: {},
    };
    const filteredMediaUrls = mediaUrls.filter((u): u is string => Boolean(u));
    if (filteredMediaUrls.length > 0) {
      const afterPromises: Promise<void>[] = [];
      for (const contrib of contributors) {
        if (contrib.afterBatch) {
          afterPromises.push(
            contrib.afterBatch(session, { mediaUrls: filteredMediaUrls }, batchState),
          );
        }
      }
      if (afterPromises.length > 0) {
        await Promise.all(afterPromises);
      }
    }

    const variantsByUrl: MediaVariantsLookup = batchState.variantsByUrl ?? new Map();
    const blurhashByUrl: MediaBlurHashLookup = batchState.blurhashByUrl ?? new Map();
    const site = preloadedSite ?? parseSiteBatch(results, variantsByUrl);
    const blurhashEnabled = site.blurhashEnabled !== false;

    for (let c = 0; c < contributors.length; c++) {
      const count = contribCounts[c] ?? 0;
      if (count === 0) continue;
      contributors[c]!.parseResults?.(results, idx, batchState, variantsByUrl, count);
      idx += count;
    }

    return {
      site,
      extras: batchState.extras,
      buildEntry(locale) {
        if (!entryRow || trRows.length === 0) return null;
        const chosen = trRows.find((t) => t.locale === locale) ?? trRows[0];
        if (!chosen) return null;

        const resolvedPluginMeta: Record<string, unknown> | undefined = !isProtectedEntry
          ? {
              ...(batchState.pluginMetaByEntry?.get(entryRow.id) ?? {}),
              ...(batchState.entryPluginMeta ?? {}),
            }
          : undefined;
        const entry: EntryDetailDTO = {
          id: entryRow.id,
          slug: entryRow.slug,
          path: buildEntryPath(
            {
              id: entryRow.id,
              slug: entryRow.slug,
              type: entryRow.type,
              publishedAt: entryRow.published_at,
              updatedAt: entryRow.updated_at,
            },
            getPostPermalinkFormatFromSite(site),
          ),
          type: entryRow.type as EntryType,
          status: entryRow.status as EntryStatus,
          pinned: Boolean(entryRow.pinned),
          listed: Boolean(entryRow.listed),
          coverImage: resolveVariantUrlOrOriginal(entryRow.cover_image, "lg", variantsByUrl),
          coverBlurhash: resolveCoverBlurhash(entryRow.cover_image, blurhashByUrl, blurhashEnabled),
          publishedAt: entryRow.published_at ?? null,
          updatedAt: entryRow.updated_at,
          author: {
            id: entryRow.author_id,
            username: entryRow.username ?? "unknown",
            displayName: entryRow.display_name ?? "Unknown",
            avatarUrl: resolveVariantUrlOrOriginal(entryRow.avatar_url, "xs", variantsByUrl),
          },
          tags: batchState.entryTags ?? [],
          ...(batchState.entryCategory !== undefined ? { category: batchState.entryCategory } : {}),
          locale: chosen.locale as SupportedLocale,
          requestedLocale: locale,
          isFallbackLocale: chosen.locale !== locale,
          availableLocales: trRows.map((t) => t.locale as SupportedLocale),
          title: chosen.title,
          summary: isProtectedEntry ? "" : chosen.summary,
          aiSummary: isProtectedEntry ? null : (chosen.ai_summary ?? null),
          readingTimeMinutes: isProtectedEntry
            ? 0
            : estimateReadingMinutesFromLengths(
                Number(chosen.plain_len ?? 0),
                Number(chosen.plain_bytes ?? 0),
              ),
          isProtected: isProtectedEntry,
          passwordHint: isProtectedEntry ? (entryRow.password_hint ?? null) : null,
          ...(isRawHtmlEntry ? { allowRawHtml: true } : {}),
          ...(resolvedPluginMeta && Object.keys(resolvedPluginMeta).length > 0
            ? { pluginMeta: resolvedPluginMeta }
            : {}),
          contentMd: isProtectedEntry || !includeContentMd ? "" : (chosen.content_md ?? ""),
          renderedHtml: isProtectedEntry
            ? ""
            : isRawHtmlEntry
              ? chosen.rendered_html
              : rewriteResponsiveImagesInHtml(chosen.rendered_html, "lg", variantsByUrl, {
                  blurhashLookup: blurhashByUrl,
                  blurhashEnabled,
                }),
          toc: isProtectedEntry ? [] : safeJson<TocItem[]>(chosen.toc_json, []),
          features: isProtectedEntry
            ? { ...DEFAULT_FEATURES }
            : safeJson<EntryFeatures>(chosen.features_json, DEFAULT_FEATURES),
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
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
    return {
      site: preloadedSite ?? DEFAULT_PUBLIC_SITE_CONFIG,
      buildEntry: () => null,
    };
  }
}
