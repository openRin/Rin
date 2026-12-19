import type { MediaReferenceKind } from "@openrin/contracts";
import { batchStatements } from "@openrin/db";
import type { RinEnv } from "@openrin/server";
import { enqueueTask } from "@openrin/server/task-queue";
import {
  type LiveLightweightMediaRef,
  queryLiveLightweightMediaRefs,
  SETTING_KEY_TO_KIND,
} from "./media-live-refs.ts";
import {
  buildMultiRowMediaRefInsertStatements,
  compactExcerpt,
  extractReferencedMediaKeys,
} from "./media-refs.ts";

export { SETTING_KEY_TO_KIND };

const BACKFILL_SETTINGS_KEY = "media.refs_backfilling";
const INDEXED_SETTINGS_KEY = "media.refs_indexed";
const MEDIA_BACKFILL_TASK = "media:backfill-refs";

export type MediaBackfillStage = "light" | "moments" | "comments" | "entries";

export type BackfillRefRecord = LiveLightweightMediaRef;

export function insertMediaRefStmt(
  rawDb: D1Database,
  key: string,
  kind: MediaReferenceKind,
  id: number,
  label: string,
): D1PreparedStatement {
  return rawDb
    .prepare(
      "INSERT OR IGNORE INTO media_references (media_key, ref_kind, ref_id, ref_label) VALUES (?, ?, ?, ?)",
    )
    .bind(key, kind, id, label);
}

export async function collectLightweightMediaRefs(rawDb: D1Database): Promise<BackfillRefRecord[]> {
  return queryLiveLightweightMediaRefs(rawDb);
}

async function flushStatements(rawDb: D1Database, stmts: D1PreparedStatement[]): Promise<void> {
  if (stmts.length > 0) await batchStatements(rawDb, stmts, 50);
}

export async function runMediaRefsBackfillChunk(
  rawDb: D1Database,
  env: RinEnv,
  offset: number,
  batchSize = 10,
  stage: MediaBackfillStage = "light",
  afterId?: number,
): Promise<{ done: boolean; processedEntries: number }> {
  const safeOffset = Math.max(0, Math.floor(offset));
  const useKeyset = typeof afterId === "number" && Number.isFinite(afterId) && afterId >= 0;
  const safeAfterId = useKeyset ? Math.floor(afterId) : 0;
  const safeLimit = Math.max(1, Math.min(50, Math.floor(batchSize)));
  const rowsToInsert: Array<{ key: string; kind: MediaReferenceKind; id: number; label: string }> =
    [];

  if (stage === "light") {
    const refs = await collectLightweightMediaRefs(rawDb);
    const stmts: D1PreparedStatement[] = [
      rawDb.prepare("DELETE FROM media_references"),
      ...buildMultiRowMediaRefInsertStatements(
        rawDb,
        refs.map((r) => ({ key: r.mediaKey, kind: r.kind, id: r.id, label: r.label })),
      ),
    ];
    await flushStatements(rawDb, stmts);
    await enqueueTask(env, {
      type: MEDIA_BACKFILL_TASK,
      data: { stage: "moments", offset: 0, afterId: 0, batchSize: 20 },
    });
    return { done: false, processedEntries: 0 };
  }

  if (stage === "moments") {
    const momentLimit = Math.max(1, Math.min(50, Math.floor(batchSize || 20)));
    const momentsRes = useKeyset
      ? await rawDb
          .prepare(
            "SELECT id, content_md, media_json, translations_json FROM moments WHERE id > ? ORDER BY id ASC LIMIT ?",
          )
          .bind(safeAfterId, momentLimit)
          .all<{ id: number; content_md: string; media_json: string; translations_json: string }>()
      : await rawDb
          .prepare(
            "SELECT id, content_md, media_json, translations_json FROM moments ORDER BY id ASC LIMIT ? OFFSET ?",
          )
          .bind(momentLimit, safeOffset)
          .all<{ id: number; content_md: string; media_json: string; translations_json: string }>();
    const moments = momentsRes.results ?? [];
    for (const m of moments) {
      const label = compactExcerpt(m.content_md) || `#${m.id}`;
      for (const k of extractReferencedMediaKeys([
        m.content_md,
        m.media_json,
        m.translations_json,
      ])) {
        rowsToInsert.push({ key: k, kind: "moment", id: m.id, label });
      }
    }
    await flushStatements(rawDb, buildMultiRowMediaRefInsertStatements(rawDb, rowsToInsert));
    const hasMore = moments.length === momentLimit;
    const nextAfterId = moments[moments.length - 1]?.id ?? safeAfterId;
    await enqueueTask(env, {
      type: MEDIA_BACKFILL_TASK,
      data: hasMore
        ? {
            stage: "moments",
            offset: useKeyset ? 0 : safeOffset + momentLimit,
            afterId: nextAfterId,
            batchSize: momentLimit,
          }
        : { stage: "comments", offset: 0, afterId: 0, batchSize: 20 },
    });
    return { done: false, processedEntries: 0 };
  }

  if (stage === "comments") {
    const commentLimit = Math.max(1, Math.min(50, Math.floor(batchSize || 20)));
    const commentsRes = useKeyset
      ? await rawDb
          .prepare(
            "SELECT id, content FROM comments WHERE id > ? AND (instr(content, '/blob/') > 0 OR instr(content, 'http') > 0 OR instr(content, 'uploads/') > 0) ORDER BY id ASC LIMIT ?",
          )
          .bind(safeAfterId, commentLimit)
          .all<{ id: number; content: string }>()
      : await rawDb
          .prepare(
            "SELECT id, content FROM comments WHERE instr(content, '/blob/') > 0 OR instr(content, 'http') > 0 OR instr(content, 'uploads/') > 0 ORDER BY id ASC LIMIT ? OFFSET ?",
          )
          .bind(commentLimit, safeOffset)
          .all<{ id: number; content: string }>();
    const comments = commentsRes.results ?? [];
    for (const c of comments) {
      const label = compactExcerpt(c.content) || `#${c.id}`;
      for (const k of extractReferencedMediaKeys([c.content])) {
        rowsToInsert.push({ key: k, kind: "comment", id: c.id, label });
      }
    }
    await flushStatements(rawDb, buildMultiRowMediaRefInsertStatements(rawDb, rowsToInsert));
    const hasMore = comments.length === commentLimit;
    const nextAfterId = comments[comments.length - 1]?.id ?? safeAfterId;
    await enqueueTask(env, {
      type: MEDIA_BACKFILL_TASK,
      data: hasMore
        ? {
            stage: "comments",
            offset: useKeyset ? 0 : safeOffset + commentLimit,
            afterId: nextAfterId,
            batchSize: commentLimit,
          }
        : { stage: "entries", offset: 0, afterId: 0, batchSize: 10 },
    });
    return { done: false, processedEntries: 0 };
  }

  const entriesRes = useKeyset
    ? await rawDb
        .prepare("SELECT id, slug, cover_image FROM entries WHERE id > ? ORDER BY id ASC LIMIT ?")
        .bind(safeAfterId, safeLimit)
        .all<{ id: number; slug: string; cover_image: string | null }>()
    : await rawDb
        .prepare("SELECT id, slug, cover_image FROM entries ORDER BY id ASC LIMIT ? OFFSET ?")
        .bind(safeLimit, safeOffset)
        .all<{ id: number; slug: string; cover_image: string | null }>();
  const entries = entriesRes.results ?? [];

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
      const label = trs.find((t) => t.title.trim())?.title.trim() || entry.slug || `#${entry.id}`;
      const texts: Array<string | null> = [
        entry.cover_image,
        ...trs.map((t) => t.content_md || t.rendered_html),
      ];
      for (const k of extractReferencedMediaKeys(texts)) {
        rowsToInsert.push({ key: k, kind: "entry", id: entry.id, label });
      }
    }
  }

  const stmts = buildMultiRowMediaRefInsertStatements(rawDb, rowsToInsert);
  const hasMore = entries.length === safeLimit;
  const nextAfterId = entries[entries.length - 1]?.id ?? safeAfterId;
  if (!hasMore) {
    const nowIso = new Date().toISOString();
    stmts.push(
      rawDb
        .prepare(
          `INSERT OR REPLACE INTO site_settings (key, value_json, is_public, updated_at) VALUES ('${INDEXED_SETTINGS_KEY}', 'true', 0, ?)`,
        )
        .bind(nowIso),
      rawDb.prepare(`DELETE FROM site_settings WHERE key = '${BACKFILL_SETTINGS_KEY}'`),
    );
  }

  await flushStatements(rawDb, stmts);

  if (hasMore) {
    await enqueueTask(env, {
      type: MEDIA_BACKFILL_TASK,
      data: {
        stage: "entries",
        offset: useKeyset ? 0 : safeOffset + safeLimit,
        afterId: nextAfterId,
        batchSize: safeLimit,
      },
    });
  }

  return { done: !hasMore, processedEntries: entries.length };
}
