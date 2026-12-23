import type {
  MediaCollectLiveRefsPayload,
  MediaRewriteUrlsPayload,
} from "@openrin/blog-core/events";
import { isMissingTableError } from "@openrin/core";

export function registerEntriesMediaHooks(payload: MediaCollectLiveRefsPayload): void {
  payload.chunkContributors.push({
    id: "entries",
    async collect({ db, limit, offset, afterId, helpers }) {
      const rawDb = db as unknown as D1Database;
      const safeLimit = Math.max(1, Math.min(50, Math.floor(limit || 10)));
      const useKeyset = typeof afterId === "number" && Number.isFinite(afterId) && afterId >= 0;
      const entriesRes = await (useKeyset
        ? rawDb
            .prepare(
              "SELECT id, slug, cover_image FROM entries WHERE id > ? ORDER BY id ASC LIMIT ?",
            )
            .bind(Math.floor(afterId), safeLimit)
        : rawDb
            .prepare("SELECT id, slug, cover_image FROM entries ORDER BY id ASC LIMIT ? OFFSET ?")
            .bind(safeLimit, offset)
      ).all<{ id: number; slug: string; cover_image: string | null }>();
      const entries = entriesRes.results ?? [];

      const rows: Array<{ key: string; kind: "entry"; id: number; label: string }> = [];
      if (entries.length > 0) {
        const entryIds = entries.map((e) => e.id);
        const placeholders = entryIds.map(() => "?").join(", ");
        const trRes = await rawDb
          .prepare(
            `SELECT entry_id, title, content_md, rendered_html FROM entry_translations WHERE entry_id IN (${placeholders}) ORDER BY sort_order ASC, id ASC`,
          )
          .bind(...entryIds)
          .all<{
            entry_id: number;
            title: string;
            content_md: string;
            rendered_html: string;
          }>();

        const trByEntry = new Map<
          number,
          Array<{ title: string; content_md: string; rendered_html: string }>
        >();
        for (const tr of trRes.results ?? []) {
          const list = trByEntry.get(tr.entry_id) ?? [];
          list.push(tr);
          trByEntry.set(tr.entry_id, list);
        }

        for (const entry of entries) {
          const trs = trByEntry.get(entry.id) ?? [];
          const label =
            trs.find((t) => t.title.trim())?.title.trim() || entry.slug || `#${entry.id}`;
          const texts: Array<string | null> = [
            entry.cover_image,
            ...trs.map((t) => t.content_md || t.rendered_html),
          ];
          for (const key of helpers.extractReferencedMediaKeys(texts)) {
            rows.push({ key, kind: "entry", id: entry.id, label });
          }
        }
      }

      const hasMore = entries.length === safeLimit;
      const nextAfterId = entries[entries.length - 1]?.id ?? (useKeyset ? Math.floor(afterId) : 0);
      return {
        rows,
        hasMore,
        nextOffset: useKeyset ? 0 : offset + safeLimit,
        nextAfterId,
        processedCount: entries.length,
      };
    },
    async scanAll({ db, helpers }) {
      const rawDb = db as unknown as D1Database;
      let entryCoversRes: D1Result<unknown> | undefined;
      let trRes: D1Result<unknown> | undefined;
      try {
        [entryCoversRes, trRes] = await rawDb.batch([
          rawDb.prepare("SELECT id, slug, cover_image FROM entries"),
          rawDb.prepare(
            "SELECT entry_id, title, CASE WHEN content_md != '' THEN content_md ELSE rendered_html END AS body FROM entry_translations ORDER BY sort_order ASC, id ASC",
          ),
        ]);
      } catch (err) {
        if (isMissingTableError(err)) return [];
        throw err;
      }

      const entryLabelById = new Map<number, string>();
      const entryTextsById = new Map<number, Array<string | null>>();
      for (const tr of (trRes?.results ?? []) as Array<{
        entry_id: number;
        title: string;
        body: string;
      }>) {
        if (!entryLabelById.has(tr.entry_id) && tr.title.trim()) {
          entryLabelById.set(tr.entry_id, tr.title.trim());
        }
        const list = entryTextsById.get(tr.entry_id) ?? [];
        list.push(tr.body);
        entryTextsById.set(tr.entry_id, list);
      }

      const recs: Array<{ mediaKey: string; kind: "entry"; id: number; label: string }> = [];
      for (const entry of (entryCoversRes?.results ?? []) as Array<{
        id: number;
        slug: string;
        cover_image: string | null;
      }>) {
        const label = entryLabelById.get(entry.id) ?? (entry.slug || `#${entry.id}`);
        const texts = [entry.cover_image, ...(entryTextsById.get(entry.id) ?? [])];
        for (const mediaKey of helpers.extractReferencedMediaKeys(texts)) {
          recs.push({ mediaKey, kind: "entry", id: entry.id, label });
        }
      }
      return recs;
    },
  });
}

export function registerEntriesMediaRewriteHooks(payload: MediaRewriteUrlsPayload): void {
  payload.chunkContributors.push({
    id: "entries",
    async run({ db, offset, afterId, nowIso, opts, helpers }) {
      const rawDb = db as unknown as D1Database;
      const limit = 15;
      const useKeyset = typeof afterId === "number" && Number.isFinite(afterId) && afterId >= 0;
      const entriesRes = await (useKeyset
        ? rawDb
            .prepare("SELECT id, cover_image FROM entries WHERE id > ? ORDER BY id ASC LIMIT ?")
            .bind(Math.floor(afterId), limit)
        : rawDb
            .prepare("SELECT id, cover_image FROM entries ORDER BY id ASC LIMIT ? OFFSET ?")
            .bind(limit, offset)
      ).all<{ id: number; cover_image: string | null }>();
      const entries = entriesRes.results ?? [];
      if (entries.length === 0) return { hasMore: false, updated: 0, nextOffset: 0 };

      const stmts: D1PreparedStatement[] = [];
      for (const entry of entries) {
        if (entry.cover_image) {
          const nextCover = helpers.rewriteSingleMediaUrl(entry.cover_image, opts);
          if (nextCover !== entry.cover_image) {
            stmts.push(
              rawDb
                .prepare("UPDATE entries SET cover_image = ?, updated_at = ? WHERE id = ?")
                .bind(nextCover, nowIso, entry.id),
            );
          }
        }
      }

      const entryIds = entries.map((e) => e.id);
      const placeholders = entryIds.map(() => "?").join(", ");
      const trRes = await rawDb
        .prepare(
          `SELECT id, entry_id, content_md, rendered_html FROM entry_translations WHERE entry_id IN (${placeholders})`,
        )
        .bind(...entryIds)
        .all<{ id: number; entry_id: number; content_md: string; rendered_html: string }>();

      for (const tr of trRes.results ?? []) {
        const nextMd = helpers.rewriteMediaUrlsInText(tr.content_md, opts);
        const nextHtml = helpers.rewriteMediaUrlsInText(tr.rendered_html, opts);
        if (nextMd !== tr.content_md || nextHtml !== tr.rendered_html) {
          stmts.push(
            rawDb
              .prepare(
                "UPDATE entry_translations SET content_md = ?, rendered_html = ?, updated_at = ? WHERE entry_id = ? AND id = ?",
              )
              .bind(nextMd, nextHtml, nowIso, tr.entry_id, tr.id),
          );
        }
      }

      await helpers.flushStatements(db, stmts);
      const hasMore = entries.length === limit;
      return {
        hasMore,
        updated: stmts.length,
        lastId: entries[entries.length - 1]?.id,
        nextOffset: hasMore ? (useKeyset ? 0 : offset + limit) : 0,
      };
    },
  });
}
