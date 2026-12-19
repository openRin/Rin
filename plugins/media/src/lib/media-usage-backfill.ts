import type { MediaReferenceKind } from "@openrin/contracts";
import { batchStatements } from "@openrin/db";
import type { RinEnv } from "@openrin/server";
import { enqueueTask } from "@openrin/server/task-queue";
import { compactExcerpt, extractReferencedMediaKeys } from "./media-refs.ts";

const BACKFILL_SETTINGS_KEY = "media.refs_backfilling";
const INDEXED_SETTINGS_KEY = "media.refs_indexed";
const MEDIA_BACKFILL_TASK = "media:backfill-refs";

export const SETTING_KEY_TO_KIND: Record<string, MediaReferenceKind> = {
  "site.avatar": "site_avatar",
  "site.favicon": "site_favicon",
  "site.footer": "site_footer",
  "friends.notice": "friends_notice",
};

export type MediaBackfillStage = "light" | "moments" | "comments" | "entries";

export interface BackfillRefRecord {
  mediaKey: string;
  kind: MediaReferenceKind;
  id: number;
  label: string;
}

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
  const [friendsRes, usersRes, settingsRes] = await rawDb.batch([
    rawDb.prepare("SELECT id, name, avatar_url FROM friends WHERE avatar_url != ''"),
    rawDb.prepare(
      "SELECT id, username, display_name, avatar_url FROM users WHERE avatar_url IS NOT NULL AND avatar_url != ''",
    ),
    rawDb.prepare(
      "SELECT key, value_json FROM site_settings WHERE key IN ('site.avatar', 'site.favicon', 'site.footer', 'friends.notice') OR (key != 'storage.s3' AND (instr(value_json, '/') > 0 OR instr(value_json, '.') > 0))",
    ),
  ]);

  const refs: BackfillRefRecord[] = [];
  const pushKeys = (kind: MediaReferenceKind, id: number, label: string, texts: string[]) => {
    for (const mediaKey of extractReferencedMediaKeys(texts)) {
      refs.push({ mediaKey, kind, id, label });
    }
  };

  for (const f of (friendsRes?.results ?? []) as Array<{
    id: number;
    name: string;
    avatar_url: string;
  }>) {
    pushKeys("friend", f.id, f.name, [f.avatar_url]);
  }
  for (const u of (usersRes?.results ?? []) as Array<{
    id: number;
    username: string;
    display_name: string;
    avatar_url: string;
  }>) {
    pushKeys("user_avatar", u.id, u.display_name || u.username, [u.avatar_url]);
  }
  for (const s of (settingsRes?.results ?? []) as Array<{ key: string; value_json: string }>) {
    if (s.key === "storage.s3") continue;
    pushKeys(SETTING_KEY_TO_KIND[s.key] ?? "setting", 0, s.key, [s.value_json]);
  }
  return refs;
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
): Promise<{ done: boolean; processedEntries: number }> {
  const safeOffset = Math.max(0, Math.floor(offset));
  const safeLimit = Math.max(1, Math.min(50, Math.floor(batchSize)));
  const insert = (key: string, kind: MediaReferenceKind, id: number, label: string) =>
    insertMediaRefStmt(rawDb, key, kind, id, label);

  if (stage === "light") {
    const refs = await collectLightweightMediaRefs(rawDb);
    const stmts: D1PreparedStatement[] = [
      rawDb.prepare("DELETE FROM media_references"),
      ...refs.map((r) => insert(r.mediaKey, r.kind, r.id, r.label)),
    ];
    await flushStatements(rawDb, stmts);
    await enqueueTask(env, {
      type: MEDIA_BACKFILL_TASK,
      data: { stage: "moments", offset: 0, batchSize: 20 },
    });
    return { done: false, processedEntries: 0 };
  }

  if (stage === "moments") {
    const momentLimit = Math.max(1, Math.min(50, Math.floor(batchSize || 20)));
    const momentsRes = await rawDb
      .prepare(
        "SELECT id, content_md, media_json, translations_json FROM moments ORDER BY id ASC LIMIT ? OFFSET ?",
      )
      .bind(momentLimit, safeOffset)
      .all<{ id: number; content_md: string; media_json: string; translations_json: string }>();
    const moments = momentsRes.results ?? [];
    const stmts: D1PreparedStatement[] = [];
    for (const m of moments) {
      const label = compactExcerpt(m.content_md) || `#${m.id}`;
      for (const k of extractReferencedMediaKeys([
        m.content_md,
        m.media_json,
        m.translations_json,
      ])) {
        stmts.push(insert(k, "moment", m.id, label));
      }
    }
    await flushStatements(rawDb, stmts);
    const hasMore = moments.length === momentLimit;
    await enqueueTask(env, {
      type: MEDIA_BACKFILL_TASK,
      data: hasMore
        ? { stage: "moments", offset: safeOffset + momentLimit, batchSize: momentLimit }
        : { stage: "comments", offset: 0, batchSize: 20 },
    });
    return { done: false, processedEntries: 0 };
  }

  if (stage === "comments") {
    const commentLimit = Math.max(1, Math.min(50, Math.floor(batchSize || 20)));
    const commentsRes = await rawDb
      .prepare(
        "SELECT id, content FROM comments WHERE instr(content, '/blob/') > 0 OR instr(content, 'http') > 0 OR instr(content, 'uploads/') > 0 ORDER BY id ASC LIMIT ? OFFSET ?",
      )
      .bind(commentLimit, safeOffset)
      .all<{ id: number; content: string }>();
    const comments = commentsRes.results ?? [];
    const stmts: D1PreparedStatement[] = [];
    for (const c of comments) {
      const label = compactExcerpt(c.content) || `#${c.id}`;
      for (const k of extractReferencedMediaKeys([c.content])) {
        stmts.push(insert(k, "comment", c.id, label));
      }
    }
    await flushStatements(rawDb, stmts);
    const hasMore = comments.length === commentLimit;
    await enqueueTask(env, {
      type: MEDIA_BACKFILL_TASK,
      data: hasMore
        ? { stage: "comments", offset: safeOffset + commentLimit, batchSize: commentLimit }
        : { stage: "entries", offset: 0, batchSize: 10 },
    });
    return { done: false, processedEntries: 0 };
  }

  const stmts: D1PreparedStatement[] = [];
  const entriesRes = await rawDb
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
        stmts.push(insert(k, "entry", entry.id, label));
      }
    }
  }

  const hasMore = entries.length === safeLimit;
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
      data: { stage: "entries", offset: safeOffset + safeLimit, batchSize: safeLimit },
    });
  }

  return { done: !hasMore, processedEntries: entries.length };
}
