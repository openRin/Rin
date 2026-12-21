import type {
  MediaCollectLiveRefsPayload,
  MediaRewriteUrlsPayload,
} from "@openrin/blog-core/events";
import { isMissingTableError } from "@openrin/core";
import { safeJsonParse } from "@openrin/server/utils";

interface MomentMediaRow {
  id: number;
  content_md: string;
  rendered_html?: string;
  media_json: string;
  translations_json: string;
}

export function registerMomentsMediaHooks(payload: MediaCollectLiveRefsPayload): void {
  payload.chunkContributors.push({
    id: "moments",
    async collect({ db, limit, offset, afterId, helpers }) {
      const rawDb = db as unknown as D1Database;
      const momentLimit = Math.max(1, Math.min(50, Math.floor(limit || 20)));
      const useKeyset = typeof afterId === "number" && Number.isFinite(afterId) && afterId >= 0;
      let moments: MomentMediaRow[];
      try {
        const res = useKeyset
          ? await rawDb
              .prepare(
                "SELECT id, content_md, media_json, translations_json FROM moments WHERE id > ? ORDER BY id ASC LIMIT ?",
              )
              .bind(Math.floor(afterId), momentLimit)
              .all<MomentMediaRow>()
          : await rawDb
              .prepare(
                "SELECT id, content_md, media_json, translations_json FROM moments ORDER BY id ASC LIMIT ? OFFSET ?",
              )
              .bind(momentLimit, offset)
              .all<MomentMediaRow>();
        moments = res.results ?? [];
      } catch (err) {
        if (isMissingTableError(err)) {
          return { rows: [], hasMore: false, nextOffset: 0, nextAfterId: 0, processedCount: 0 };
        }
        throw err;
      }

      const rows: Array<{ key: string; kind: "moment"; id: number; label: string }> = [];
      for (const m of moments) {
        const label = helpers.compactExcerpt(m.content_md) || `#${m.id}`;
        for (const key of helpers.extractReferencedMediaKeys([
          m.content_md,
          m.media_json,
          m.translations_json,
        ])) {
          rows.push({ key, kind: "moment", id: m.id, label });
        }
      }
      const hasMore = moments.length === momentLimit;
      const nextAfterId = moments[moments.length - 1]?.id ?? (useKeyset ? Math.floor(afterId) : 0);
      return {
        rows,
        hasMore,
        nextOffset: useKeyset ? 0 : offset + momentLimit,
        nextAfterId,
        processedCount: moments.length,
      };
    },
    async scanAll({ db, helpers }) {
      const rawDb = db as unknown as D1Database;
      let moments: MomentMediaRow[];
      try {
        const res = await rawDb
          .prepare("SELECT id, content_md, media_json, translations_json FROM moments")
          .all<MomentMediaRow>();
        moments = res.results ?? [];
      } catch (err) {
        if (isMissingTableError(err)) return [];
        throw err;
      }
      const recs: Array<{ mediaKey: string; kind: "moment"; id: number; label: string }> = [];
      for (const m of moments) {
        const label = helpers.compactExcerpt(m.content_md) || `#${m.id}`;
        for (const mediaKey of helpers.extractReferencedMediaKeys([
          m.content_md,
          m.media_json,
          m.translations_json,
        ])) {
          recs.push({ mediaKey, kind: "moment", id: m.id, label });
        }
      }
      return recs;
    },
  });
}

export function registerMomentsMediaRewriteHooks(payload: MediaRewriteUrlsPayload): void {
  payload.chunkContributors.push({
    id: "moments",
    async run({ db, offset, afterId, nowIso, opts, helpers }) {
      const rawDb = db as unknown as D1Database;
      const limit = 25;
      const useKeyset = typeof afterId === "number" && Number.isFinite(afterId) && afterId >= 0;
      let rows: MomentMediaRow[];
      try {
        const res = useKeyset
          ? await rawDb
              .prepare(
                "SELECT id, content_md, rendered_html, media_json, translations_json FROM moments WHERE id > ? ORDER BY id ASC LIMIT ?",
              )
              .bind(Math.floor(afterId), limit)
              .all<MomentMediaRow>()
          : await rawDb
              .prepare(
                "SELECT id, content_md, rendered_html, media_json, translations_json FROM moments ORDER BY id ASC LIMIT ? OFFSET ?",
              )
              .bind(limit, offset)
              .all<MomentMediaRow>();
        rows = res.results ?? [];
      } catch (err) {
        if (isMissingTableError(err)) return { hasMore: false, updated: 0, nextOffset: 0 };
        throw err;
      }

      const stmts: D1PreparedStatement[] = [];
      for (const m of rows) {
        const renderedHtml = m.rendered_html ?? "";
        const nextMd = helpers.rewriteMediaUrlsInText(m.content_md, opts);
        const nextHtml = helpers.rewriteMediaUrlsInText(renderedHtml, opts);
        const parsedMedia = safeJsonParse<unknown>(m.media_json, []);
        const nextMediaVal = helpers.rewriteJsonValueMediaUrls(parsedMedia, opts, "single");
        const nextMediaJson =
          nextMediaVal === parsedMedia ? m.media_json : JSON.stringify(nextMediaVal);
        const parsedTr = safeJsonParse<unknown>(m.translations_json, {});
        const nextTrVal = helpers.rewriteJsonValueMediaUrls(parsedTr, opts, "text");
        const nextTrJson = nextTrVal === parsedTr ? m.translations_json : JSON.stringify(nextTrVal);

        if (
          nextMd !== m.content_md ||
          nextHtml !== renderedHtml ||
          nextMediaJson !== m.media_json ||
          nextTrJson !== m.translations_json
        ) {
          stmts.push(
            rawDb
              .prepare(
                "UPDATE moments SET content_md = ?, rendered_html = ?, media_json = ?, translations_json = ?, updated_at = ? WHERE id = ?",
              )
              .bind(nextMd, nextHtml, nextMediaJson, nextTrJson, nowIso, m.id),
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
