import type { TagDTO } from "@openrin/blog-core/contracts";
import { type FastBatchContributor, PUBLIC_ENTRY_LISTED_SQL } from "@openrin/blog-core/fast-reader";
import { chunkArray } from "@openrin/db";

interface EntryTagRow {
  entry_id: number;
  tag_id: number;
  slug: string;
  name: string;
}

export const tagsEntriesContributor: FastBatchContributor = {
  buildFilter(session, { type, tagSlug }) {
    if (!tagSlug) return null;
    return {
      whereSql:
        "e.id IN (SELECT et.entry_id FROM tags tg INNER JOIN entry_tags et ON et.tag_id = tg.id WHERE tg.slug = ?)",
      whereArgs: [tagSlug],
      rtt1Statements: [
        session
          .prepare(
            `SELECT t.id AS tag_id, t.slug, t.name FROM tags t WHERE t.slug = ? AND EXISTS (SELECT 1 FROM entry_tags et INNER JOIN entries e ON e.id = et.entry_id WHERE et.tag_id = t.id AND e.type = ? AND ${PUBLIC_ENTRY_LISTED_SQL}) LIMIT 1`,
          )
          .bind(tagSlug, type),
      ],
      parseRtt1(results, offset, state) {
        const raw = (results[offset]?.results?.[0] ?? null) as {
          id?: number;
          tag_id?: number;
          slug: string;
          name: string;
        } | null;
        state.matchedTag = raw
          ? { id: raw.tag_id ?? raw.id!, slug: raw.slug, name: raw.name }
          : null;
        return 1;
      },
    };
  },
  buildStatements(session, ctx) {
    if (ctx.pageSubQuery && ctx.pageBindArgs) {
      return [
        session
          .prepare(
            `SELECT et.entry_id, tg.id AS tag_id, tg.slug, tg.name FROM entry_tags et INNER JOIN tags tg ON et.tag_id = tg.id WHERE et.entry_id IN (${ctx.pageSubQuery})`,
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
          `SELECT et.entry_id, tg.id AS tag_id, tg.slug, tg.name FROM entry_tags et INNER JOIN tags tg ON et.tag_id = tg.id WHERE et.entry_id IN (${placeholders})`,
        )
        .bind(...chunk);
    });
  },
  parseResults(results, offset, state, _variants, stmtCount = 0) {
    const map = new Map<number, TagDTO[]>();
    for (let i = 0; i < stmtCount; i++) {
      const rows = (results[offset + i]?.results ?? []) as EntryTagRow[];
      for (const row of rows) {
        const list = map.get(row.entry_id) ?? [];
        list.push({ id: row.tag_id, slug: row.slug, name: row.name });
        map.set(row.entry_id, list);
      }
    }
    state.tagsByEntry = map;
    return stmtCount;
  },
};

export const tagsEntryContributor: FastBatchContributor = {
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
