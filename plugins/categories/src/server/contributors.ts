import type { CategorySummaryDTO } from "@openrin/blog-core/contracts";
import type { FastBatchContributor } from "@openrin/blog-core/fast-reader";
import { chunkArray } from "@openrin/db";
import { buildCategoryIdsFilter } from "../lib/sql.ts";

interface EntryCategoryRow {
  entry_id: number;
  category_id: number;
  slug: string;
  name: string;
}

export const categoriesEntriesContributor: FastBatchContributor = {
  buildFilter(_session, { categoryIds, categorySlug }) {
    if (categoryIds && categoryIds.length > 0) {
      return buildCategoryIdsFilter(categoryIds);
    }
    if (categorySlug) {
      return {
        whereSql:
          "e.category_id IN (WITH RECURSIVE cat_desc(id, depth) AS (SELECT id, 0 FROM categories WHERE slug = ? UNION ALL SELECT c.id, cd.depth + 1 FROM categories c INNER JOIN cat_desc cd ON c.parent_id = cd.id WHERE cd.depth < 32) SELECT id FROM cat_desc)",
        whereArgs: [categorySlug],
      };
    }
    return null;
  },
  buildStatements(session, ctx) {
    if (ctx.pageSubQuery && ctx.pageBindArgs) {
      return [
        session
          .prepare(
            `SELECT e.id AS entry_id, c.id AS category_id, c.slug, c.name FROM entries e INNER JOIN categories c ON e.category_id = c.id WHERE e.id IN (${ctx.pageSubQuery})`,
          )
          .bind(...ctx.pageBindArgs),
      ];
    }
    const entryIds = ctx.entryIds ?? [];
    if (entryIds.length === 0) return [];
    return chunkArray(entryIds, 80).map((chunk) => {
      const placeholders = chunk.map(() => "?").join(", ");
      return session
        .prepare(
          `SELECT e.id AS entry_id, c.id AS category_id, c.slug, c.name FROM entries e INNER JOIN categories c ON e.category_id = c.id WHERE e.id IN (${placeholders})`,
        )
        .bind(...chunk);
    });
  },
  parseResults(results, offset, state, _variants, stmtCount = 0) {
    const map = new Map<number, CategorySummaryDTO>();
    for (let i = 0; i < stmtCount; i++) {
      const rows = (results[offset + i]?.results ?? []) as EntryCategoryRow[];
      for (const row of rows) {
        map.set(row.entry_id, {
          id: row.category_id,
          slug: row.slug,
          name: row.name,
        });
      }
    }
    state.categoryByEntry = map;
    return stmtCount;
  },
};

export const categoriesEntryContributor: FastBatchContributor = {
  buildStatements(session, ctx) {
    if (!ctx.subQuery || !ctx.bindArgs) return [];
    return [
      session
        .prepare(
          `SELECT c.id AS category_id, c.slug, c.name FROM entries e INNER JOIN categories c ON e.category_id = c.id WHERE e.id = ${ctx.subQuery} LIMIT 1`,
        )
        .bind(...ctx.bindArgs),
    ];
  },
  parseResults(results, offset, state) {
    const row = (results[offset]?.results?.[0] ?? null) as {
      category_id: number;
      slug: string;
      name: string;
    } | null;
    state.entryCategory = row ? { id: row.category_id, slug: row.slug, name: row.name } : null;
    return 1;
  },
};
