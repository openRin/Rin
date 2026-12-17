import type { TagDTO } from "@openrin/contracts";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import { TAGS_MIGRATIONS } from "./migrations.ts";

export { TAGS_MIGRATIONS };

const PUBLIC_ENTRY_LISTED_SQL =
  "e.status = 'published' AND (e.published_at IS NULL OR e.published_at <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) AND e.listed = 1";

function slugify(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

function chunkArray<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

interface FastBatchState {
  tagsByEntry?: Map<number, TagDTO[]>;
  matchedTag?: TagDTO | null;
  entryTags?: TagDTO[];
}

interface FastBatchSession {
  prepare(query: string): D1PreparedStatement;
}

interface FastBatchContributor {
  buildStatements: (
    session: FastBatchSession,
    ctx: {
      type: string;
      tagSlug?: string;
      entryIds?: readonly number[];
      subQuery?: string;
      bindArgs?: readonly (string | number)[];
    },
  ) => D1PreparedStatement[];
  parseResults: (
    results: ReadonlyArray<D1Result<unknown>>,
    offset: number,
    state: FastBatchState,
    variantsByUrl?: unknown,
    stmtCount?: number,
  ) => number;
}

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
    if (ctx.entryIds !== undefined) {
      if (ctx.entryIds.length === 0) return [];
      const stmts: D1PreparedStatement[] = [];
      const CHUNK = 80;
      for (let i = 0; i < ctx.entryIds.length; i += CHUNK) {
        const chunk = ctx.entryIds.slice(i, i + CHUNK);
        const placeholders = chunk.map(() => "?").join(", ");
        stmts.push(
          session
            .prepare(
              `SELECT et.entry_id, tg.id AS tag_id, tg.slug, tg.name FROM entry_tags et INNER JOIN tags tg ON et.tag_id = tg.id WHERE et.entry_id IN (${placeholders})`,
            )
            .bind(...chunk),
        );
      }
      return stmts;
    }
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
  parseResults(results, offset, state, _variantsByUrl, stmtCount = 1) {
    const map = state.tagsByEntry ?? new Map<number, TagDTO[]>();
    // In paginated mode (when matchedTag is not queried here), all statements are chunked entry_tags queries.
    const rows: Array<{
      entry_id: number;
      tag_id: number;
      slug: string;
      name: string;
    }> = [];
    for (let i = 0; i < stmtCount; i++) {
      const res = results[offset + i]?.results as
        | Array<{ entry_id?: number; tag_id?: number; id?: number; slug: string; name: string }>
        | undefined;
      if (!res) continue;
      if (i === 1 && stmtCount === 2 && res[0] && res[0].entry_id === undefined) {
        state.matchedTag = (res[0] ?? null) as TagDTO | null;
      } else {
        for (const r of res) {
          if (r.entry_id !== undefined && r.tag_id !== undefined) {
            rows.push({ entry_id: r.entry_id, tag_id: r.tag_id, slug: r.slug, name: r.name });
          }
        }
      }
    }
    for (const row of rows) {
      const list = map.get(row.entry_id) ?? [];
      list.push({ id: row.tag_id, slug: row.slug, name: row.name });
      map.set(row.entry_id, list);
    }
    state.tagsByEntry = map;
    return stmtCount;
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
    const dbSvc = ctx.require("db");
    const router = ctx.require("router");

    ctx.onDispose(
      router.lazy("/v1/tags", () => import("./routes.ts").then((m) => m.createTagsRoutes())),
    );

    ctx.on("entry:write-batch", ({ entryId, isNew, body, nowIso, statements, db: reqDb }) => {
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
            targetDb
              .prepare(
                "INSERT OR IGNORE INTO entry_tags (entry_id, tag_id, created_at) SELECT ?, id, ? FROM tags WHERE slug = ? LIMIT 1",
              )
              .bind(entryId, nowIso, tagSlug),
          );
        }
      } else {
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
    });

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

    ctx.on("public:entries-contributors", (list) => [...list, tagsFastBatchContributor]);
    ctx.on("public:entry-contributors", (list) => [...list, tagsEntryBatchContributor]);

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
