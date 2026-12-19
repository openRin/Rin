export const MAX_CATEGORY_IN_PARAMS = 80;

export interface CategoryIdsFilterClause {
  whereSql: string;
  whereArgs: (string | number)[];
}

/**
 * Builds an indexed SQL predicate filtering `e.category_id` against a set of
 * category IDs while keeping bound parameters strictly <= 80 per statement
 * (well under Cloudflare D1's 100-parameter limit).
 *
 * - <= 80 IDs: direct `e.category_id IN (?, ?, ...)` bound list.
 * - > 80 IDs: single-parameter `json_each(?)` subquery (still uses `entries_category_idx`).
 */
export function buildCategoryIdsFilter(
  categoryIds: readonly number[] | undefined,
): CategoryIdsFilterClause | null {
  if (!categoryIds || categoryIds.length === 0) return null;
  const safeIds: number[] = [];
  const seen = new Set<number>();
  for (const rawId of categoryIds) {
    const id = Number(rawId);
    if (Number.isSafeInteger(id) && id > 0 && !seen.has(id)) {
      seen.add(id);
      safeIds.push(id);
    }
  }
  if (safeIds.length === 0) return null;
  if (safeIds.length <= MAX_CATEGORY_IN_PARAMS) {
    return {
      whereSql: `e.category_id IN (${safeIds.map(() => "?").join(", ")})`,
      whereArgs: safeIds,
    };
  }
  return {
    whereSql: "e.category_id IN (SELECT CAST(value AS INTEGER) FROM json_each(?))",
    whereArgs: [JSON.stringify(safeIds)],
  };
}
