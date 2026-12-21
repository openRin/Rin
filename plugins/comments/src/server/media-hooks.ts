import type {
  MediaCollectLiveRefsPayload,
  MediaRewriteUrlsPayload,
} from "@openrin/blog-core/events";
import { isMissingTableError } from "@openrin/core";

export function registerCommentsMediaHooks(payload: MediaCollectLiveRefsPayload): void {
  payload.chunkContributors.push({
    id: "comments",
    async collect({ db, limit, offset, afterId, helpers }) {
      const rawDb = db as unknown as D1Database;
      const commentLimit = Math.max(1, Math.min(50, Math.floor(limit || 20)));
      const useKeyset = typeof afterId === "number" && Number.isFinite(afterId) && afterId >= 0;
      let comments: Array<{ id: number; content: string }>;
      try {
        const res = useKeyset
          ? await rawDb
              .prepare(
                "SELECT id, content FROM comments WHERE id > ? AND (instr(content, '/blob/') > 0 OR instr(content, 'http') > 0 OR instr(content, 'uploads/') > 0) ORDER BY id ASC LIMIT ?",
              )
              .bind(Math.floor(afterId), commentLimit)
              .all<{ id: number; content: string }>()
          : await rawDb
              .prepare(
                "SELECT id, content FROM comments WHERE instr(content, '/blob/') > 0 OR instr(content, 'http') > 0 OR instr(content, 'uploads/') > 0 ORDER BY id ASC LIMIT ? OFFSET ?",
              )
              .bind(commentLimit, offset)
              .all<{ id: number; content: string }>();
        comments = res.results ?? [];
      } catch (err) {
        if (isMissingTableError(err)) {
          return { rows: [], hasMore: false, nextOffset: 0, nextAfterId: 0, processedCount: 0 };
        }
        throw err;
      }

      const rows: Array<{ key: string; kind: "comment"; id: number; label: string }> = [];
      for (const c of comments) {
        const label = helpers.compactExcerpt(c.content) || `#${c.id}`;
        for (const key of helpers.extractReferencedMediaKeys([c.content])) {
          rows.push({ key, kind: "comment", id: c.id, label });
        }
      }
      const hasMore = comments.length === commentLimit;
      const nextAfterId =
        comments[comments.length - 1]?.id ?? (useKeyset ? Math.floor(afterId) : 0);
      return {
        rows,
        hasMore,
        nextOffset: useKeyset ? 0 : offset + commentLimit,
        nextAfterId,
        processedCount: comments.length,
      };
    },
    async scanAll({ db, helpers }) {
      const rawDb = db as unknown as D1Database;
      let comments: Array<{ id: number; content: string }>;
      try {
        const res = await rawDb
          .prepare(
            "SELECT id, content FROM comments WHERE instr(content, '/') > 0 OR instr(content, '.') > 0",
          )
          .all<{ id: number; content: string }>();
        comments = res.results ?? [];
      } catch (err) {
        if (isMissingTableError(err)) return [];
        throw err;
      }
      const recs: Array<{ mediaKey: string; kind: "comment"; id: number; label: string }> = [];
      for (const c of comments) {
        const label = helpers.compactExcerpt(c.content) || `#${c.id}`;
        for (const mediaKey of helpers.extractReferencedMediaKeys([c.content])) {
          recs.push({ mediaKey, kind: "comment", id: c.id, label });
        }
      }
      return recs;
    },
  });
}

export function registerCommentsMediaRewriteHooks(payload: MediaRewriteUrlsPayload): void {
  payload.chunkContributors.push({
    id: "comments",
    async run({ db, offset, afterId, opts, helpers }) {
      const rawDb = db as unknown as D1Database;
      const limit = 40;
      const useKeyset = typeof afterId === "number" && Number.isFinite(afterId) && afterId >= 0;
      let rows: Array<{ id: number; content: string }>;
      try {
        const res = useKeyset
          ? await rawDb
              .prepare("SELECT id, content FROM comments WHERE id > ? ORDER BY id ASC LIMIT ?")
              .bind(Math.floor(afterId), limit)
              .all<{ id: number; content: string }>()
          : await rawDb
              .prepare("SELECT id, content FROM comments ORDER BY id ASC LIMIT ? OFFSET ?")
              .bind(limit, offset)
              .all<{ id: number; content: string }>();
        rows = res.results ?? [];
      } catch (err) {
        if (isMissingTableError(err)) return { hasMore: false, updated: 0, nextOffset: 0 };
        throw err;
      }

      const stmts: D1PreparedStatement[] = [];
      for (const c of rows) {
        const next = helpers.rewriteMediaUrlsInText(c.content, opts);
        if (next !== c.content) {
          stmts.push(
            rawDb.prepare("UPDATE comments SET content = ? WHERE id = ?").bind(next, c.id),
          );
        }
      }
      await helpers.flushStatements(db, stmts);
      const hasMore = rows.length === limit;
      return {
        hasMore,
        updated: stmts.length,
        lastId: rows[rows.length - 1]?.id,
        nextOffset: hasMore ? (useKeyset ? 0 : offset + limit) : 0,
      };
    },
  });
}
