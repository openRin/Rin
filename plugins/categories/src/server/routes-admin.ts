import type {} from "@openrin/blog-core";
import {
  type CategoryDTO,
  CreateCategorySchema,
  UpdateCategorySchema,
} from "@openrin/blog-core/contracts";
import type { InferOutput } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import {
  hasPermission,
  parseCacheEpochFromBatchResult,
  prepareCacheEpochBumpStatement,
} from "@openrin/core";
import { prepInsert, prepUpdate, type TableRow } from "@openrin/db";
import type { ServerEnv } from "@openrin/server";
import { requirePermission } from "@openrin/server/auth";
import { setCacheScope } from "@openrin/server/cache-scope";
import { AppError, validateJson } from "@openrin/server/errors";
import { parseIdParam } from "@openrin/server/utils";
import { slugifyCategory, wouldCreateCycle } from "../lib/tree.ts";
import { loadAdminCategoriesTree, loadRawCategories } from "./queries.ts";

function isUniqueConstraintError(err: unknown): boolean {
  return err instanceof Error && /UNIQUE constraint failed/i.test(err.message);
}

function toCategoryDto(row: TableRow<"categories">, postCount = 0): CategoryDTO {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    parentId: row.parent_id,
    sortOrder: Number(row.sort_order ?? 0),
    postCount,
  };
}

export function createAdminCategoriesRoutes(): Router<ServerEnv> {
  const app = new Router<ServerEnv>();

  app.get("/", async (c) => {
    const user = c.get("user");
    if (
      !user ||
      (!hasPermission(user.role, "entries:manage:any") &&
        !hasPermission(user.role, "entries:manage:own"))
    ) {
      throw new AppError("FORBIDDEN", 403, "categories.insufficientPermission");
    }
    const { flat, tree } = await loadAdminCategoriesTree(c.get("db"));
    return c.json({ items: flat, tree });
  });

  app.post(
    "/",
    requirePermission("entries:manage:any"),
    validateJson(CreateCategorySchema, "categories.invalidPayload"),
    async (c) => {
      const db = c.get("db");
      const input = c.req.valid<InferOutput<typeof CreateCategorySchema>>("json");
      const slug = input.slug?.trim() || slugifyCategory(input.name);
      if (!slug) {
        throw new AppError("BAD_REQUEST", 400, "categories.invalidSlug");
      }

      if (input.parentId !== null) {
        const parent = await db
          .prepare("SELECT id FROM categories WHERE id = ? LIMIT 1")
          .bind(input.parentId)
          .first<{ id: number }>();
        if (!parent) {
          throw new AppError("BAD_REQUEST", 400, "categories.parentNotFound");
        }
      }

      const nowIso = new Date().toISOString();
      let results: D1Result[];
      try {
        results = await db.batch([
          prepInsert(
            db,
            "categories",
            {
              slug,
              name: input.name,
              description: input.description,
              parent_id: input.parentId,
              sort_order: input.sortOrder,
              created_at: nowIso,
              updated_at: nowIso,
            },
            { returning: true },
          ),
          prepareCacheEpochBumpStatement(db, nowIso),
        ]);
      } catch (err) {
        if (isUniqueConstraintError(err)) {
          throw new AppError("CONFLICT", 409, "categories.slugExists", { params: { slug } });
        }
        throw err;
      }

      const row = results[0]?.results?.[0] as TableRow<"categories">;
      const cacheEpoch = parseCacheEpochFromBatchResult(
        results[1] as D1Result<{ value_json?: string }>,
      );
      setCacheScope(c, "full");
      return c.json({ category: toCategoryDto(row, 0), cacheEpoch }, 201);
    },
  );

  app.put(
    "/:id",
    requirePermission("entries:manage:any"),
    validateJson(UpdateCategorySchema, "categories.invalidPayload"),
    async (c) => {
      const id = parseIdParam(c, "id", "categories.invalidId");
      const db = c.get("db");
      const input = c.req.valid<InferOutput<typeof UpdateCategorySchema>>("json");

      const allRows = await loadRawCategories(db);
      const existing = allRows.find((r) => r.id === id);
      if (!existing) {
        throw new AppError("NOT_FOUND", 404, "categories.notFound");
      }

      const nextParentId = input.parentId !== undefined ? input.parentId : existing.parent_id;
      if (input.parentId !== undefined && nextParentId !== null) {
        const simplified = allRows.map((r) => ({ id: r.id, parentId: r.parent_id }));
        if (wouldCreateCycle(simplified, id, nextParentId)) {
          throw new AppError("BAD_REQUEST", 400, "categories.cycleDetected");
        }
        if (!allRows.some((r) => r.id === nextParentId)) {
          throw new AppError("BAD_REQUEST", 400, "categories.parentNotFound");
        }
      }

      const nextSlug = input.slug !== undefined ? input.slug.trim() : existing.slug;
      if (!nextSlug) {
        throw new AppError("BAD_REQUEST", 400, "categories.invalidSlug");
      }

      const nowIso = new Date().toISOString();
      let results: D1Result[];
      try {
        results = await db.batch([
          prepUpdate(
            db,
            "categories",
            {
              name: input.name,
              slug: input.slug !== undefined ? nextSlug : undefined,
              description: input.description,
              parent_id: input.parentId !== undefined ? nextParentId : undefined,
              sort_order: input.sortOrder,
              updated_at: nowIso,
            },
            { id },
            { returning: true },
          ),
          prepareCacheEpochBumpStatement(db, nowIso),
        ]);
      } catch (err) {
        if (isUniqueConstraintError(err)) {
          throw new AppError("CONFLICT", 409, "categories.slugExists", {
            params: { slug: nextSlug },
          });
        }
        throw err;
      }

      const updated = (results[0]?.results?.[0] ?? null) as TableRow<"categories"> | null;
      if (!updated) {
        throw new AppError("NOT_FOUND", 404, "categories.notFound");
      }
      const cacheEpoch = parseCacheEpochFromBatchResult(
        results[1] as D1Result<{ value_json?: string }>,
      );
      setCacheScope(c, "full");
      return c.json({ category: toCategoryDto(updated), cacheEpoch });
    },
  );

  app.delete("/:id", requirePermission("entries:manage:any"), async (c) => {
    const id = parseIdParam(c, "id", "categories.invalidId");
    const db = c.get("db");
    const existing = await db
      .prepare("SELECT id, parent_id FROM categories WHERE id = ? LIMIT 1")
      .bind(id)
      .first<{ id: number; parent_id: number | null }>();
    if (!existing) {
      throw new AppError("NOT_FOUND", 404, "categories.notFound");
    }

    const nowIso = new Date().toISOString();
    const results = await db.batch([
      db.prepare("UPDATE entries SET category_id = NULL WHERE category_id = ?").bind(id),
      db
        .prepare(
          "UPDATE categories SET parent_id = (SELECT CASE WHEN p.parent_id IS NOT NULL AND p.parent_id != p.id AND EXISTS(SELECT 1 FROM categories gp WHERE gp.id = p.parent_id) THEN p.parent_id ELSE NULL END FROM categories p WHERE p.id = ?), updated_at = ? WHERE parent_id = ?",
        )
        .bind(id, nowIso, id),
      db.prepare("DELETE FROM categories WHERE id = ?").bind(id),
      prepareCacheEpochBumpStatement(db, nowIso),
    ]);

    const cacheEpoch = parseCacheEpochFromBatchResult(
      results[3] as D1Result<{ value_json?: string }>,
    );
    setCacheScope(c, "full");
    return c.json({ ok: true, cacheEpoch });
  });

  return app;
}
