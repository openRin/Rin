import type { SupportedLocale, TagDTO } from "@openrin/contracts";
import {
  type FastBatchContributor,
  fetchPublishedEntriesBatchFast,
  PUBLIC_ENTRY_LISTED_SQL,
} from "@openrin/core";
import { normalizeLocaleTag } from "@openrin/i18n";
import { defineServerPlugin, type PluginMigration } from "@openrin/plugin-kernel/server";
import type { ServerEnv } from "../../env.ts";
import { Router } from "../../router.ts";
import { slugify } from "../../utils.ts";

export const TAGS_MIGRATIONS: readonly PluginMigration[] = [
  {
    name: "0001_init_tags.sql",
    ownedTables: ["tags", "entry_tags"],
    sql: `CREATE TABLE IF NOT EXISTS tags (
  id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS tags_slug_unique ON tags (slug);
CREATE TABLE IF NOT EXISTS entry_tags (
  entry_id INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  PRIMARY KEY (entry_id, tag_id)
);
CREATE INDEX IF NOT EXISTS entry_tags_tag_idx ON entry_tags (tag_id, entry_id);`,
  },
];

export const tagsEntryBatchContributor: FastBatchContributor = {
  buildStatements(session, ctx) {
    if (!ctx.subQuery || !ctx.bindArgs) return [];
    return [
      session
        .prepare(
          `SELECT tg.id AS tag_id, tg.slug, tg.name FROM entry_tags et INNER JOIN tags tg ON et.tag_id = tg.id WHERE et.entry_id = ${ctx.subQuery}`,
        )
        .bind(...ctx.bindArgs),
    ];
  },
  parseResults(results, offset, state) {
    const rows = (results[offset]?.results ?? []) as Array<{
      tag_id: number;
      slug: string;
      name: string;
    }>;
    state.entryTags = rows.map((tg) => ({ id: tg.tag_id, slug: tg.slug, name: tg.name }));
    return 1;
  },
};

export const tagsFastBatchContributor: FastBatchContributor = {
  buildStatements(session, ctx) {
    const stmts = [
      session
        .prepare(
          `SELECT et.entry_id, tg.id AS tag_id, tg.slug, tg.name FROM entry_tags et INNER JOIN tags tg ON et.tag_id = tg.id INNER JOIN entries e ON et.entry_id = e.id WHERE e.type = ? AND ${PUBLIC_ENTRY_LISTED_SQL}`,
        )
        .bind(ctx.type),
    ];
    if (ctx.tagSlug) {
      stmts.push(
        session
          .prepare(
            `SELECT t.id, t.slug, t.name FROM tags t WHERE t.slug = ? AND EXISTS (SELECT 1 FROM entry_tags et INNER JOIN entries e ON e.id = et.entry_id WHERE et.tag_id = t.id AND e.type = ? AND ${PUBLIC_ENTRY_LISTED_SQL}) LIMIT 1`,
          )
          .bind(ctx.tagSlug, ctx.type),
      );
    }
    return stmts;
  },
  parseResults(results, offset, state) {
    const rows = (results[offset]?.results ?? []) as Array<{
      entry_id: number;
      tag_id: number;
      slug: string;
      name: string;
    }>;
    const map = new Map<number, TagDTO[]>();
    for (const row of rows) {
      const list = map.get(row.entry_id) ?? [];
      list.push({ id: row.tag_id, slug: row.slug, name: row.name });
      map.set(row.entry_id, list);
    }
    state.tagsByEntry = map;
    if (results[offset + 1]) {
      state.matchedTag = (results[offset + 1]?.results?.[0] ?? null) as TagDTO | null;
      return 2;
    }
    return 1;
  },
};

export const tagsServerPlugin = defineServerPlugin({
  id: "tags",
  name: "Tags",
  description: "Entry tagging, tag cloud directory, and tag-based filtering",
  defaultEnabled: true,
  ownedTables: ["tags", "entry_tags"],
  migrations: TAGS_MIGRATIONS,
  inject: ["db", "router"],
  apply(ctx) {
    const db = ctx.require("db").raw;
    const router = ctx.require("router");

    const tagsRouter = new Router<ServerEnv>();
    tagsRouter.get("/", async (c) => {
      const batch = await fetchPublishedEntriesBatchFast(c.get("rawDb"), {
        type: "post",
        contributors: [tagsFastBatchContributor],
      });
      const locale = normalizeLocaleTag(c.req.query("locale")) ?? batch.site.i18n.defaultLocale;
      const items = batch.buildTagCounts(locale as SupportedLocale);
      c.header("Cache-Control", "public, max-age=15, s-maxage=60, stale-while-revalidate=300");
      return c.json({ items });
    });
    ctx.onDispose(router.route("/v1/tags", tagsRouter as unknown as Router));

    ctx.on("entry:write-batch", ({ entryId, isNew, body, nowIso, statements }) => {
      const rawTags = body.tagSlugs;
      if (!Array.isArray(rawTags)) return;
      const cleanSlugs = [...new Set(rawTags.map((t) => slugify(String(t))).filter(Boolean))];
      if (isNew) {
        for (const tagSlug of cleanSlugs) {
          statements.push(
            db
              .prepare("INSERT OR IGNORE INTO tags (slug, name, created_at) VALUES (?, ?, ?)")
              .bind(tagSlug, tagSlug, nowIso),
            db
              .prepare(
                "INSERT OR IGNORE INTO entry_tags (entry_id, tag_id, created_at) SELECT ?, id, ? FROM tags WHERE slug = ? LIMIT 1",
              )
              .bind(entryId, nowIso, tagSlug),
          );
        }
      } else {
        statements.push(db.prepare("DELETE FROM entry_tags WHERE entry_id = ?").bind(entryId));
        for (const tagSlug of cleanSlugs) {
          statements.push(
            db
              .prepare("INSERT OR IGNORE INTO tags (slug, name, created_at) VALUES (?, ?, ?)")
              .bind(tagSlug, tagSlug, nowIso),
            db
              .prepare(
                "INSERT OR IGNORE INTO entry_tags (entry_id, tag_id, created_at) SELECT ?, id, ? FROM tags WHERE slug = ? LIMIT 1",
              )
              .bind(entryId, nowIso, tagSlug),
          );
        }
      }
    });

    ctx.on("entry:hydrate-batch", async ({ entryIds, entries }) => {
      if (entryIds.length === 0) return;
      const placeholders = entryIds.map(() => "?").join(", ");
      const res = await db
        .prepare(
          `SELECT et.entry_id, tg.slug FROM entry_tags et INNER JOIN tags tg ON et.tag_id = tg.id WHERE et.entry_id IN (${placeholders})`,
        )
        .bind(...entryIds)
        .all<{ entry_id: number; slug: string }>();
      const tagMap = new Map<number, string[]>();
      for (const r of res.results ?? []) {
        const list = tagMap.get(r.entry_id) ?? [];
        list.push(r.slug);
        tagMap.set(r.entry_id, list);
      }
      for (const entry of entries) {
        const id = Number(entry.id);
        entry.tagSlugs = tagMap.get(id) ?? [];
      }
    });

    ctx.on("entries:filter", ({ query, conditions, params }) => {
      const tag = query.tag?.trim();
      if (!tag) return;
      conditions.push(
        "EXISTS (SELECT 1 FROM entry_tags et INNER JOIN tags tg ON et.tag_id = tg.id WHERE et.entry_id = e.id AND tg.slug = ?)",
      );
      params.push(tag);
    });

    ctx.on("sitemap:urls", async (urls) => {
      const res = await db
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
