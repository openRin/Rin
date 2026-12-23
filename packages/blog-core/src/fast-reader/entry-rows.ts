import {
  extractBlurHashFragmentFromUrl,
  lookupBlurHashForUrl,
  type MediaBlurHashLookup,
  type MediaVariantsLookup,
  type PublicSiteConfig,
  type SupportedLocale,
} from "@openrin/contracts/lite";
import type {
  CategoryDTO,
  CategorySummaryDTO,
  CommentDTO,
  EntryStatsDTO,
  EntryStatus,
  EntrySummaryDTO,
  EntryType,
  TagDTO,
} from "../contracts/index.ts";
import { buildEntryPath, getPostPermalinkFormatFromSite } from "../permalink.ts";
import {
  estimateReadingMinutesFromLengths,
  type FastD1Client,
  resolveVariantUrlOrOriginal,
} from "./shared.ts";

export interface FastBatchState {
  entryId?: number;
  tagsByEntry?: Map<number, TagDTO[]>;
  matchedTag?: TagDTO | null;
  entryTags?: TagDTO[];
  categoryByEntry?: Map<number, CategorySummaryDTO>;
  matchedCategory?: CategoryDTO | null;
  entryCategory?: CategorySummaryDTO | null;
  entryPluginMeta?: Record<string, unknown>;
  pluginMetaByEntry?: Map<number, Record<string, unknown>>;
  stats?: EntryStatsDTO;
  comments?: CommentDTO[];
  variantsByUrl?: MediaVariantsLookup;
  blurhashByUrl?: MediaBlurHashLookup;
  extras?: Record<string, unknown>;
}

const FORBIDDEN_META_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export function setEntryPluginMeta(
  state: FastBatchState,
  entryId: number | null,
  pluginId: string,
  value: unknown,
): void {
  if (!pluginId || FORBIDDEN_META_KEYS.has(pluginId)) return;
  if (entryId === null) {
    if (!state.entryPluginMeta) state.entryPluginMeta = {};
    if (value === undefined) {
      delete state.entryPluginMeta[pluginId];
    } else {
      state.entryPluginMeta[pluginId] = value;
    }
    return;
  }
  if (!state.pluginMetaByEntry) state.pluginMetaByEntry = new Map();
  let map = state.pluginMetaByEntry.get(entryId);
  if (!map) {
    map = {};
    state.pluginMetaByEntry.set(entryId, map);
  }
  if (value === undefined) {
    delete map[pluginId];
  } else {
    map[pluginId] = value;
  }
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
    ctx: {
      type: EntryType;
      tagSlug?: string;
      categorySlug?: string;
      categoryIds?: readonly number[];
    },
  ) => FastBatchFilterPlan | null;
  buildStatements?: (
    session: FastD1Client,
    ctx: {
      type: EntryType;
      tagSlug?: string;
      categorySlug?: string;
      categoryIds?: readonly number[];
      entryIds?: readonly number[];
      mediaUrls?: readonly string[];
      subQuery?: string;
      bindArgs?: readonly (string | number)[];
      pageSubQuery?: string;
      pageBindArgs?: readonly (string | number)[];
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
  allow_raw_html?: number;
  cover_image: string | null;
  password_hash?: string | null;
  password_hint?: string | null;
  published_at: string | null;
  updated_at: string;
  author_id: number;
  username: string | null;
  display_name: string | null;
  avatar_url: string | null;
  _total?: number;
  _translations_json?: string;
}

export function isMissingPasswordColumnError(err: unknown): boolean {
  return err instanceof Error && /no such column:\s*(?:e\.)?password_hash/i.test(err.message);
}

export function isMissingPasswordHintColumnError(err: unknown): boolean {
  return err instanceof Error && /no such column:\s*(?:e\.)?password_hint/i.test(err.message);
}

export function isMissingPinnedAtColumnError(err: unknown): boolean {
  return (
    err instanceof Error &&
    /(?:no such column:\s*(?:e\.|pe\.)?pinned_at|no column named pinned_at)/i.test(err.message)
  );
}

export function isMissingAllowRawHtmlColumnError(err: unknown): boolean {
  return (
    err instanceof Error &&
    /(?:no such column:\s*(?:e\.|pe\.)?allow_raw_html|no column named allow_raw_html)/i.test(
      err.message,
    )
  );
}

export interface RawEntryLightTrRow {
  entry_id: number;
  locale: string;
  title: string;
  summary: string;
  ai_summary: string | null;
  excerpt_text?: string;
  plain_len?: number;
  plain_bytes?: number;
  rendered_html?: string;
  sort_order?: number;
  id?: number;
}

export function sortEmbeddedTranslations<T extends { sort_order?: number; id?: number }>(
  rows: T[],
): T[] {
  if (rows.length <= 1) return rows;
  rows.sort((a, b) => {
    const orderDiff = Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0);
    if (orderDiff !== 0) return orderDiff;
    return Number(a.id ?? 0) - Number(b.id ?? 0);
  });
  return rows;
}

const CJK_BREAK_PUNCT = new Set(["。", "！", "？", "；", "，", "、"]);

export function formatAutoExcerpt(rawText: string, title?: string, maxLen = 360): string {
  let text = rawText.replace(/\s+/g, " ").trim();
  if (!text) return "";

  const normalizedTitle = title?.replace(/\s+/g, " ").trim();
  if (normalizedTitle && text.startsWith(normalizedTitle)) {
    const rest = text.slice(normalizedTitle.length);
    if (rest.length === 0 || /^[\s.,:;!?\-—–/()[\]：；，。！？、》）】]/.test(rest)) {
      text = rest.replace(/^[\s\-—–:：]+/, "").trim();
    }
  }
  if (!text) return "";
  if (text.length <= maxLen) return text;

  let sliced = text.slice(0, maxLen);
  const lastCode = sliced.charCodeAt(sliced.length - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    sliced = sliced.slice(0, -1);
  }

  const minBoundary = Math.floor(maxLen * 0.72);
  const lastSpace = sliced.lastIndexOf(" ");
  if (lastSpace >= minBoundary) {
    return `${sliced.slice(0, lastSpace).replace(/[\s,.;:!?，。；：！？、\-—–]+$/, "")}...`;
  }

  const minCjkScan = Math.max(minBoundary, sliced.length - 24);
  for (let i = sliced.length - 1; i >= minCjkScan; i -= 1) {
    if (CJK_BREAK_PUNCT.has(sliced[i]!)) {
      const kept = sliced.slice(0, i + 1).replace(/[，、；]+$/, "");
      if (kept.length >= minBoundary) {
        return `${kept}...`;
      }
    }
  }

  return `${sliced.replace(/[\s,.;:!?，。；：！？、\-—–]+$/, "")}...`;
}

export const SQL_NOW_UTC = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";
export const PUBLIC_ENTRY_VIEWABLE_SQL = `e.status = 'published' AND (e.published_at IS NULL OR e.published_at <= ${SQL_NOW_UTC})`;
export const PUBLIC_ENTRY_LISTED_SQL = `${PUBLIC_ENTRY_VIEWABLE_SQL} AND e.listed = 1`;

export function buildPublishedWhereAndArgs(
  type: EntryType,
  filterPlans: readonly FastBatchFilterPlan[],
  localeForFilter: SupportedLocale | null,
): { whereSql: string; whereArgs: (string | number)[] } {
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
    whereParts.push("EXISTS (SELECT 1 FROM entry_translations t_any WHERE t_any.entry_id = e.id)");
  }
  return { whereSql: whereParts.join(" AND "), whereArgs };
}

export function resolveCoverBlurhash(
  coverImage: string | null | undefined,
  blurhashByUrl?: MediaBlurHashLookup,
  blurhashEnabled = true,
): string | null {
  if (!blurhashEnabled || !coverImage) return null;
  const fromLookup = lookupBlurHashForUrl(coverImage, blurhashByUrl)?.blurhash?.trim();
  if (fromLookup) return fromLookup;
  const fromFragment = extractBlurHashFragmentFromUrl(coverImage)?.blurhash?.trim();
  return fromFragment || null;
}

export function mapEntrySummaryRows(params: {
  entryRows: readonly RawEntryListRow[];
  trByEntry: ReadonlyMap<number, readonly RawEntryLightTrRow[]>;
  tagsByEntry: ReadonlyMap<number, TagDTO[]>;
  categoryByEntry?: ReadonlyMap<number, CategorySummaryDTO>;
  pluginMetaByEntry?: ReadonlyMap<number, Record<string, unknown>>;
  variantsByUrl: MediaVariantsLookup;
  blurhashByUrl?: MediaBlurHashLookup;
  site: PublicSiteConfig;
  locale: SupportedLocale;
  sqlTotal: number;
  sqlPaginationLocale?: SupportedLocale;
  pageOverride?: { limit?: number; offset?: number };
}): { items: EntrySummaryDTO[]; total: number } {
  const {
    entryRows,
    trByEntry,
    tagsByEntry,
    categoryByEntry,
    pluginMetaByEntry,
    variantsByUrl,
    blurhashByUrl,
    site,
    locale,
    sqlTotal,
    sqlPaginationLocale,
    pageOverride,
  } = params;
  const blurhashEnabled = site.blurhashEnabled !== false;
  const defaultLocale = site.i18n.defaultLocale;
  const permalinkFormat = getPostPermalinkFormatFromSite(site);
  const hideForLocale = !site.i18n.showUntranslatedInList && locale !== defaultLocale;
  const items: EntrySummaryDTO[] = [];
  for (const entry of entryRows) {
    const list = trByEntry.get(entry.id) ?? [];
    if (list.length === 0) continue;
    const exact = list.find((t) => t.locale === locale);
    if (hideForLocale && !exact) continue;
    const chosen = exact ?? list[0];
    if (!chosen) continue;
    const isProtected = Boolean(entry.password_hash);
    const entryPluginMeta = !isProtected ? pluginMetaByEntry?.get(entry.id) : undefined;
    const manualSummary = chosen.summary.trim();
    const resolvedSummary = isProtected
      ? ""
      : manualSummary
        ? chosen.summary
        : formatAutoExcerpt(chosen.excerpt_text ?? "", chosen.title);
    items.push({
      id: entry.id,
      slug: entry.slug,
      path: buildEntryPath(
        {
          id: entry.id,
          slug: entry.slug,
          type: entry.type,
          publishedAt: entry.published_at,
          updatedAt: entry.updated_at,
        },
        permalinkFormat,
      ),
      type: entry.type as EntryType,
      status: entry.status as EntryStatus,
      pinned: Boolean(entry.pinned),
      listed: Boolean(entry.listed),
      coverImage: resolveVariantUrlOrOriginal(entry.cover_image, "md", variantsByUrl),
      coverBlurhash: resolveCoverBlurhash(entry.cover_image, blurhashByUrl, blurhashEnabled),
      publishedAt: entry.published_at ?? null,
      updatedAt: entry.updated_at,
      author: {
        id: entry.author_id,
        username: entry.username ?? "unknown",
        displayName: entry.display_name ?? "Unknown",
        avatarUrl: resolveVariantUrlOrOriginal(entry.avatar_url, "xs", variantsByUrl),
      },
      tags: tagsByEntry.get(entry.id) ?? [],
      ...(categoryByEntry ? { category: categoryByEntry.get(entry.id) ?? null } : {}),
      locale: chosen.locale as SupportedLocale,
      requestedLocale: locale,
      isFallbackLocale: chosen.locale !== locale,
      availableLocales: list.map((t) => t.locale as SupportedLocale),
      title: chosen.title,
      summary: resolvedSummary,
      aiSummary: isProtected ? null : (chosen.ai_summary ?? null),
      readingTimeMinutes: isProtected
        ? 0
        : estimateReadingMinutesFromLengths(
            Number(chosen.plain_len ?? 0),
            Number(chosen.plain_bytes ?? 0),
          ),
      isProtected,
      passwordHint: isProtected ? (entry.password_hint ?? null) : null,
      ...(entryPluginMeta && Object.keys(entryPluginMeta).length > 0
        ? { pluginMeta: { ...entryPluginMeta } }
        : {}),
    });
  }
  if (pageOverride && (pageOverride.limit !== undefined || pageOverride.offset !== undefined)) {
    const off = Math.max(0, pageOverride.offset ?? 0);
    const lim = Math.max(1, pageOverride.limit ?? items.length);
    return { items: items.slice(off, off + lim), total: items.length };
  }
  const jsFiltered = hideForLocale && sqlPaginationLocale !== locale;
  return { items, total: jsFiltered ? items.length : sqlTotal };
}
