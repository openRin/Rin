import type { CategoryDTO } from "@openrin/blog-core/contracts";
import {
  type FastD1Client,
  isMissingTableError,
  PUBLIC_ENTRY_LISTED_SQL,
  parseSiteBatch,
  SITE_SQL,
} from "@openrin/blog-core/fast-reader";
import type { PublicSiteConfig } from "@openrin/contracts/lite";
import { SETTING_KEYS } from "@openrin/core";
import { safeJsonParse } from "@openrin/server/utils";
import { buildCategoryTree, MAX_CATEGORY_TREE_DEPTH, type RawCategoryRow } from "../lib/tree.ts";

export interface CategoryI18nHint {
  defaultLocale?: string;
  showUntranslatedInList?: boolean;
}

interface CountRow {
  category_id: number;
  count: number;
}

const ALL_CATEGORIES_SQL =
  "SELECT id, slug, name, description, parent_id, sort_order, created_at, updated_at FROM categories ORDER BY sort_order ASC, id ASC";

const PUBLIC_ALL_COUNTS_SQL = `SELECT e.category_id, COUNT(e.id) AS count FROM entries e WHERE e.category_id IS NOT NULL AND e.type = 'post' AND ${PUBLIC_ENTRY_LISTED_SQL} AND EXISTS (SELECT 1 FROM entry_translations t WHERE t.entry_id = e.id) GROUP BY e.category_id`;

const PUBLIC_LOCALE_COUNTS_SQL = `SELECT e.category_id, COUNT(e.id) AS count FROM entries e WHERE e.category_id IS NOT NULL AND e.type = 'post' AND ${PUBLIC_ENTRY_LISTED_SQL} AND EXISTS (SELECT 1 FROM entry_translations t WHERE t.entry_id = e.id AND t.locale = ?) GROUP BY e.category_id`;

const ADMIN_COUNTS_SQL =
  "SELECT e.category_id, COUNT(e.id) AS count FROM entries e WHERE e.category_id IS NOT NULL AND e.type = 'post' GROUP BY e.category_id";

function toCountMap(rows: readonly CountRow[] | undefined): Map<number, number> {
  const map = new Map<number, number>();
  for (const r of rows ?? []) {
    map.set(Number(r.category_id), Number(r.count ?? 0));
  }
  return map;
}

function shouldUseLocaleOnlyCounts(
  explicitLocale: string | null | undefined,
  cfg: CategoryI18nHint,
): boolean {
  if (!explicitLocale) return false;
  const defaultLocale = cfg.defaultLocale ?? "zh-CN";
  return !cfg.showUntranslatedInList && explicitLocale !== defaultLocale;
}

export function findCategoryNodeBySlug(
  tree: readonly CategoryDTO[],
  slug: string,
  visited = new Set<number>(),
  depth = 0,
): CategoryDTO | null {
  for (const node of tree) {
    if (visited.has(node.id)) continue;
    visited.add(node.id);
    if (node.slug === slug) return node;
    if (depth < MAX_CATEGORY_TREE_DEPTH && node.children?.length) {
      const found = findCategoryNodeBySlug(node.children, slug, visited, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

export async function loadPublicCategoriesTree(
  db: D1Database | FastD1Client,
  explicitLocale?: string | null,
  preloadedI18n?: CategoryI18nHint,
): Promise<{ flat: CategoryDTO[]; tree: CategoryDTO[] }> {
  try {
    if (!explicitLocale || preloadedI18n) {
      const useLocaleOnly = preloadedI18n
        ? shouldUseLocaleOnlyCounts(explicitLocale, preloadedI18n)
        : false;
      const countStmt = useLocaleOnly
        ? db.prepare(PUBLIC_LOCALE_COUNTS_SQL).bind(explicitLocale)
        : db.prepare(PUBLIC_ALL_COUNTS_SQL);
      const [catRes, countRes] = await db.batch([db.prepare(ALL_CATEGORIES_SQL), countStmt]);
      const rows = (catRes?.results ?? []) as RawCategoryRow[];
      const counts = toCountMap(countRes?.results as CountRow[] | undefined);
      return buildCategoryTree(rows, counts);
    }

    const [cfgRes, catRes, allCountRes, localeCountRes] = await db.batch([
      db
        .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
        .bind(SETTING_KEYS.I18N_CONFIG),
      db.prepare(ALL_CATEGORIES_SQL),
      db.prepare(PUBLIC_ALL_COUNTS_SQL),
      db.prepare(PUBLIC_LOCALE_COUNTS_SQL).bind(explicitLocale),
    ]);
    const cfgRow = (cfgRes?.results?.[0] ?? null) as { value_json?: string } | null;
    const cfg = safeJsonParse<CategoryI18nHint>(cfgRow?.value_json, {});
    const useLocaleOnly = shouldUseLocaleOnlyCounts(explicitLocale, cfg);
    const rows = (catRes?.results ?? []) as RawCategoryRow[];
    const counts = toCountMap(
      (useLocaleOnly ? localeCountRes?.results : allCountRes?.results) as CountRow[] | undefined,
    );
    return buildCategoryTree(rows, counts);
  } catch (err) {
    if (isMissingTableError(err)) return { flat: [], tree: [] };
    throw err;
  }
}

/**
 * Cold-load helper for `/categories` SSR when `preloadedSite` is not supplied:
 * loads site settings + categories + counts in a single D1 batch (1 RTT).
 */
export async function loadPublicCategoriesTreeWithSite(
  db: D1Database | FastD1Client,
  explicitLocale?: string | null,
): Promise<{ site: PublicSiteConfig; flat: CategoryDTO[]; tree: CategoryDTO[] }> {
  try {
    if (!explicitLocale) {
      const [siteRes, catRes, countRes] = await db.batch([
        db.prepare(SITE_SQL),
        db.prepare(ALL_CATEGORIES_SQL),
        db.prepare(PUBLIC_ALL_COUNTS_SQL),
      ]);
      const site = parseSiteBatch([siteRes] as unknown as D1Result<unknown>[]);
      const rows = (catRes?.results ?? []) as RawCategoryRow[];
      const counts = toCountMap(countRes?.results as CountRow[] | undefined);
      return { site, ...buildCategoryTree(rows, counts) };
    }
    const [siteRes, catRes, allCountRes, localeCountRes] = await db.batch([
      db.prepare(SITE_SQL),
      db.prepare(ALL_CATEGORIES_SQL),
      db.prepare(PUBLIC_ALL_COUNTS_SQL),
      db.prepare(PUBLIC_LOCALE_COUNTS_SQL).bind(explicitLocale),
    ]);
    const site = parseSiteBatch([siteRes] as unknown as D1Result<unknown>[]);
    const useLocaleOnly = shouldUseLocaleOnlyCounts(explicitLocale, site.i18n);
    const rows = (catRes?.results ?? []) as RawCategoryRow[];
    const counts = toCountMap(
      (useLocaleOnly ? localeCountRes?.results : allCountRes?.results) as CountRow[] | undefined,
    );
    return { site, ...buildCategoryTree(rows, counts) };
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
    const siteRes = await db.prepare(SITE_SQL).all();
    const site = parseSiteBatch([siteRes] as unknown as D1Result<unknown>[]);
    return { site, flat: [], tree: [] };
  }
}

export async function loadAdminCategoriesTree(
  db: D1Database | FastD1Client,
): Promise<{ flat: CategoryDTO[]; tree: CategoryDTO[] }> {
  try {
    const [catRes, countRes] = await db.batch([
      db.prepare(ALL_CATEGORIES_SQL),
      db.prepare(ADMIN_COUNTS_SQL),
    ]);
    const rows = (catRes?.results ?? []) as RawCategoryRow[];
    const counts = toCountMap(countRes?.results as CountRow[] | undefined);
    return buildCategoryTree(rows, counts);
  } catch (err) {
    if (isMissingTableError(err)) return { flat: [], tree: [] };
    throw err;
  }
}

export async function loadRawCategories(db: D1Database | FastD1Client): Promise<RawCategoryRow[]> {
  try {
    const res = await db.prepare(ALL_CATEGORIES_SQL).all<RawCategoryRow>();
    return res.results ?? [];
  } catch (err) {
    if (isMissingTableError(err)) return [];
    throw err;
  }
}
