import { CATEGORY_RULE } from "./provenance.ts";
import "@openrin/blog-core/events";
import { dropEntriesCategoryColumn } from "@openrin/blog-core";
import type { CategorySummaryDTO } from "@openrin/blog-core/contracts";
import { registerBlogPermissions } from "@openrin/blog-core/rbac";
import { chunkArray } from "@openrin/db";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import { registerCategoriesServerErrors } from "./i18n/server-errors.ts";
import { buildCategoryIdsFilter } from "./lib/sql.ts";
import { getCategoryDescendantIds } from "./lib/tree.ts";
import { CATEGORIES_MIGRATIONS } from "./migrations.ts";
import { categoriesEntriesContributor, categoriesEntryContributor } from "./server/contributors.ts";
import { loadRawCategories } from "./server/queries.ts";

registerBlogPermissions();
registerCategoriesServerErrors();

export { CATEGORIES_MIGRATIONS };

export const categoriesServerPlugin = defineServerPlugin({
  id: "categories",
  name: "Categories",
  description: "Hierarchical article categories, category archive pages, and tree management",
  defaultEnabled: false,
  ownedTables: ["categories"],
  migrations: CATEGORIES_MIGRATIONS,
  async onUninstall({ db }) {
    await dropEntriesCategoryColumn(db);
  },
  inject: { required: ["db", "router"], optional: ["cache"] },
  apply(ctx) {
    const dbSvc = ctx.require("db");
    const router = ctx.require("router");

    ctx.onDispose(
      router.lazy("/v1/categories", () =>
        import("./server/routes-public.ts").then((m) => m.createPublicCategoriesRoutes()),
      ),
    );
    ctx.onDispose(
      router.lazy("/v1/admin/categories", () =>
        import("./server/routes-admin.ts").then((m) => m.createAdminCategoriesRoutes()),
      ),
    );

    ctx.inject(["cache"], (cacheCtx) => {
      const cache = cacheCtx.require("cache");
      if (cache.registerTableProvenance) {
        cacheCtx.onDispose(cache.registerTableProvenance(CATEGORY_RULE));
      }
    });

    ctx.on(
      "entry:write-batch",
      async ({ entryId, entrySlug, isNew, previousCategoryId, body, statements, db: reqDb }) => {
        const targetDb = reqDb ?? dbSvc.raw;
        if (body.categoryId === undefined) return;
        const nextCatId =
          body.categoryId === null
            ? null
            : Number.isSafeInteger(Number(body.categoryId)) && Number(body.categoryId) > 0
              ? Number(body.categoryId)
              : undefined;
        if (nextCatId === undefined) return;
        if (!isNew && previousCategoryId === nextCatId) return;
        if (!isNew && entryId && previousCategoryId === undefined) {
          const current = await targetDb
            .prepare("SELECT category_id FROM entries WHERE id = ? LIMIT 1")
            .bind(entryId)
            .first<{ category_id: number | null }>()
            .catch(() => null);
          if (current && (current.category_id ?? null) === nextCatId) {
            return;
          }
        }
        if (nextCatId === null) {
          statements.push(
            entrySlug
              ? targetDb
                  .prepare("UPDATE entries SET category_id = NULL WHERE slug = ?")
                  .bind(entrySlug)
              : targetDb
                  .prepare("UPDATE entries SET category_id = NULL WHERE id = ?")
                  .bind(entryId),
          );
          return;
        }
        statements.push(
          entrySlug
            ? targetDb
                .prepare(
                  "UPDATE entries SET category_id = (SELECT id FROM categories WHERE ? = id) WHERE slug = ?",
                )
                .bind(nextCatId, entrySlug)
            : targetDb
                .prepare(
                  "UPDATE entries SET category_id = (SELECT id FROM categories WHERE ? = id) WHERE id = ?",
                )
                .bind(nextCatId, entryId),
        );
      },
    );

    const applyCategoryRows = (
      results: ReadonlyArray<{ results?: unknown[] }>,
      offset: number,
      count: number,
      entries: Array<Record<string, unknown>>,
    ): number => {
      const catMap = new Map<number, CategorySummaryDTO>();
      for (let i = 0; i < count; i++) {
        const rows = (results[offset + i]?.results ?? []) as Array<{
          entry_id: number;
          category_id: number;
          slug: string;
          name: string;
        }>;
        for (const r of rows) {
          catMap.set(r.entry_id, { id: r.category_id, slug: r.slug, name: r.name });
        }
      }
      for (const entry of entries) {
        const id = Number(entry.id);
        const cat = catMap.get(id) ?? null;
        entry.categoryId = cat ? cat.id : null;
        entry.category = cat;
      }
      return count;
    };

    ctx.on("entry:hydrate-batch-plan", (payload) => {
      if (payload.entryIds) {
        if (payload.entryIds.length === 0) return;
        const chunks = chunkArray(payload.entryIds, 80);
        for (const chunk of chunks) {
          payload.statements.push(
            payload.db
              .prepare(
                `SELECT e.id AS entry_id, c.id AS category_id, c.slug, c.name FROM entries e INNER JOIN categories c ON e.category_id = c.id WHERE e.id IN (${chunk.map(() => "?").join(", ")})`,
              )
              .bind(...chunk),
          );
        }
        const count = chunks.length;
        payload.applyResults.push((results, offset, entries) =>
          applyCategoryRows(results, offset, count, entries),
        );
        return;
      }

      if (payload.whereClause !== undefined) {
        const stmt = payload.db.prepare(
          `SELECT e.id AS entry_id, c.id AS category_id, c.slug, c.name FROM entries e INNER JOIN categories c ON e.category_id = c.id ${payload.whereClause}`,
        );
        const whereArgs = payload.whereArgs ?? [];
        payload.statements.push(whereArgs.length > 0 ? stmt.bind(...whereArgs) : stmt);
        payload.applyResults.push((results, offset, entries) =>
          applyCategoryRows(results, offset, 1, entries),
        );
      }
    });

    ctx.on("public:entries-contributors", (list) => [...list, categoriesEntriesContributor]);
    ctx.on("public:entry-contributors", (list) => [...list, categoriesEntryContributor]);

    ctx.on("entries:filter", async ({ query, conditions, params }) => {
      const catSlug = query.category?.trim();
      if (!catSlug) return;
      const rows = await loadRawCategories(dbSvc.raw as unknown as D1Database);
      const target = rows.find((r) => r.slug === catSlug);
      if (!target) {
        conditions.push("1 = 0");
        return;
      }
      const descendantIds = getCategoryDescendantIds(
        rows.map((r) => ({ id: r.id, parentId: r.parent_id })),
        target.id,
      );
      const filterClause = buildCategoryIdsFilter(descendantIds);
      if (!filterClause) {
        conditions.push("1 = 0");
        return;
      }
      conditions.push(filterClause.whereSql);
      params.push(...filterClause.whereArgs);
    });

    ctx.on("sitemap:batch-plan", ({ db, statements, applyResults }) => {
      statements.push(
        db.prepare("SELECT slug, updated_at FROM categories ORDER BY sort_order ASC, id ASC"),
      );
      applyResults.push((results, offset, urls) => {
        urls.push({ path: "/categories", changefreq: "weekly", priority: 0.5 });
        const rows = (results[offset]?.results ?? []) as Array<{
          slug: string;
          updated_at?: string | null;
        }>;
        for (const row of rows) {
          if (!row.slug) continue;
          urls.push({
            path: `/categories/${row.slug}`,
            lastmod: row.updated_at ? row.updated_at.slice(0, 10) : undefined,
            changefreq: "weekly",
            priority: 0.4,
          });
        }
        return 1;
      });
    });
  },
});

export default categoriesServerPlugin;
