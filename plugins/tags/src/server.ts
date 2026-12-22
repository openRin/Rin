import "@openrin/blog-core/events";
import { PUBLIC_ENTRY_LISTED_SQL } from "@openrin/blog-core/fast-reader";
import { registerBlogPermissions } from "@openrin/blog-core/rbac";
import { chunkArray } from "@openrin/db";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import { TAGS_MIGRATIONS } from "./migrations.ts";
import { tagsEntriesContributor, tagsEntryContributor } from "./server/contributors.ts";

registerBlogPermissions();

export { TAGS_MIGRATIONS };

function slugify(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

export const tagsServerPlugin = defineServerPlugin({
  id: "tags",
  name: "Tags",
  description: "Entry tagging, tag cloud directory, and tag-based filtering",
  defaultEnabled: true,
  ownedTables: ["tags", "entry_tags"],
  migrations: TAGS_MIGRATIONS,
  inject: { required: ["db", "router"], optional: ["cache"] },
  apply(ctx) {
    const dbSvc = ctx.require("db");
    const router = ctx.require("router");

    ctx.onDispose(
      router.lazy("/v1/tags", () => import("./server/routes.ts").then((m) => m.createTagsRoutes())),
    );

    ctx.inject(["cache"], (cacheCtx) => {
      const cache = cacheCtx.require("cache");
      if (cache.registerTableProvenance) {
        cacheCtx.onDispose(cache.registerTableProvenance({ table: "tags", structural: true }));
        cacheCtx.onDispose(
          cache.registerTableProvenance({ table: "entry_tags", structural: true }),
        );
      }
    });

    ctx.on(
      "entry:write-batch",
      async ({ entryId, entrySlug, isNew, body, nowIso, statements, db: reqDb }) => {
        const targetDb = reqDb ?? dbSvc.raw;
        const rawTags = body.tagSlugs;
        if (!Array.isArray(rawTags)) return;
        const cleanSlugs = [...new Set(rawTags.map((t) => slugify(String(t))).filter(Boolean))];
        if (isNew) {
          for (const tagSlug of cleanSlugs) {
            statements.push(
              targetDb
                .prepare("INSERT OR IGNORE INTO tags (slug, name, created_at) VALUES (?, ?, ?)")
                .bind(tagSlug, tagSlug, nowIso),
              entrySlug
                ? targetDb
                    .prepare(
                      "INSERT OR IGNORE INTO entry_tags (entry_id, tag_id, created_at) SELECT e.id, t.id, ? FROM entries e, tags t WHERE e.slug = ? AND t.slug = ? LIMIT 1",
                    )
                    .bind(nowIso, entrySlug, tagSlug)
                : targetDb
                    .prepare(
                      "INSERT OR IGNORE INTO entry_tags (entry_id, tag_id, created_at) SELECT ?, id, ? FROM tags WHERE slug = ? LIMIT 1",
                    )
                    .bind(entryId, nowIso, tagSlug),
            );
          }
        } else {
          const existingRes = await targetDb
            .prepare(
              "SELECT tg.slug FROM entry_tags et INNER JOIN tags tg ON et.tag_id = tg.id WHERE et.entry_id = ?",
            )
            .bind(entryId)
            .all<{ slug: string }>();
          const existingSlugs = (existingRes.results ?? []).map((r) => r.slug);
          const existingSet = new Set(existingSlugs);
          if (
            existingSlugs.length === cleanSlugs.length &&
            existingSet.size === cleanSlugs.length &&
            cleanSlugs.every((slug) => existingSet.has(slug))
          ) {
            return;
          }
          statements.push(
            targetDb.prepare("DELETE FROM entry_tags WHERE entry_id = ?").bind(entryId),
          );
          for (const tagSlug of cleanSlugs) {
            statements.push(
              targetDb
                .prepare("INSERT OR IGNORE INTO tags (slug, name, created_at) VALUES (?, ?, ?)")
                .bind(tagSlug, tagSlug, nowIso),
              targetDb
                .prepare(
                  "INSERT OR IGNORE INTO entry_tags (entry_id, tag_id, created_at) SELECT ?, id, ? FROM tags WHERE slug = ? LIMIT 1",
                )
                .bind(entryId, nowIso, tagSlug),
            );
          }
        }
      },
    );

    const applyTagRows = (
      results: ReadonlyArray<{ results?: unknown[] }>,
      offset: number,
      count: number,
      entries: Array<Record<string, unknown>>,
    ): number => {
      const tagMap = new Map<number, string[]>();
      for (let i = 0; i < count; i++) {
        const rows = (results[offset + i]?.results ?? []) as Array<{
          entry_id: number;
          slug: string;
        }>;
        for (const r of rows) {
          const list = tagMap.get(r.entry_id) ?? [];
          list.push(r.slug);
          tagMap.set(r.entry_id, list);
        }
      }
      for (const entry of entries) {
        const id = Number(entry.id);
        entry.tagSlugs = tagMap.get(id) ?? [];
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
                `SELECT et.entry_id, tg.slug FROM entry_tags et INNER JOIN tags tg ON et.tag_id = tg.id WHERE et.entry_id IN (${chunk.map(() => "?").join(", ")})`,
              )
              .bind(...chunk),
          );
        }
        const count = chunks.length;
        payload.applyResults.push((results, offset, entries) =>
          applyTagRows(results, offset, count, entries),
        );
        return;
      }

      if (payload.whereClause !== undefined) {
        const stmt = payload.db.prepare(
          `SELECT et.entry_id, tg.slug FROM entry_tags et INNER JOIN tags tg ON et.tag_id = tg.id INNER JOIN entries e ON et.entry_id = e.id ${payload.whereClause}`,
        );
        const whereArgs = payload.whereArgs ?? [];
        payload.statements.push(whereArgs.length > 0 ? stmt.bind(...whereArgs) : stmt);
        payload.applyResults.push((results, offset, entries) =>
          applyTagRows(results, offset, 1, entries),
        );
      }
    });

    ctx.on("public:entries-contributors", (list) => [...list, tagsEntriesContributor]);
    ctx.on("public:entry-contributors", (list) => [...list, tagsEntryContributor]);

    ctx.on("entries:filter", ({ query, conditions, params }) => {
      const tag = query.tag?.trim();
      if (!tag) return;
      conditions.push(
        "EXISTS (SELECT 1 FROM entry_tags et INNER JOIN tags tg ON et.tag_id = tg.id WHERE et.entry_id = e.id AND tg.slug = ?)",
      );
      params.push(tag);
    });

    ctx.on("sitemap:urls", async (urls) => {
      const res = await dbSvc.raw
        .prepare(
          `SELECT DISTINCT tg.slug FROM tags tg INNER JOIN entry_tags et ON et.tag_id = tg.id INNER JOIN entries e ON e.id = et.entry_id WHERE e.type = 'post' AND ${PUBLIC_ENTRY_LISTED_SQL}`,
        )
        .all<{ slug: string }>();
      const next = [...urls, { path: "/tags", changefreq: "weekly", priority: 0.5 }];
      for (const row of res.results ?? []) {
        next.push({ path: `/tags/${row.slug}`, changefreq: "weekly", priority: 0.4 });
      }
      return next;
    });
  },
});

export default tagsServerPlugin;
