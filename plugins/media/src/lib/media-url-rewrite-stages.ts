import { isMissingTableError } from "@openrin/core";
import { buildPublicBlobUrl } from "@openrin/server/storage";
import { safeJsonParse } from "@openrin/server/utils";
import { SETTING_KEY_TO_KIND } from "./media-live-refs.ts";
import { flushStatements } from "./media-url-rewrite-job.ts";
import {
  extractLegacyHostFromAssetUrl,
  type MediaUrlRewriteOptions,
  rewriteJsonValueMediaUrls,
  rewriteMediaUrlsInText,
  rewriteSingleMediaUrl,
} from "./media-url-rewrite-utils.ts";

async function queryAllOrEmpty<T>(run: () => Promise<D1Result<T>>): Promise<T[] | null> {
  try {
    return (await run()).results ?? [];
  } catch (err) {
    if (isMissingTableError(err)) return null;
    throw err;
  }
}

export async function runAssetsOrVariantsStage(
  db: D1Database,
  table: "media_assets" | "media_variants",
  offset: number,
  targetHost: string,
  oldHostsSet: Set<string>,
  afterId?: number,
): Promise<{ hasMore: boolean; updated: number; lastId?: number }> {
  const limit = 80;
  const useKeyset = typeof afterId === "number" && Number.isFinite(afterId) && afterId >= 0;
  const rows = await queryAllOrEmpty(() =>
    useKeyset
      ? db
          .prepare(`SELECT id, key, url FROM ${table} WHERE id > ? ORDER BY id ASC LIMIT ?`)
          .bind(Math.floor(afterId), limit)
          .all<{ id: number; key: string; url: string }>()
      : db
          .prepare(`SELECT id, key, url FROM ${table} ORDER BY id ASC LIMIT ? OFFSET ?`)
          .bind(limit, offset)
          .all<{ id: number; key: string; url: string }>(),
  );
  if (!rows) return { hasMore: false, updated: 0 };

  const stmts: D1PreparedStatement[] = [];
  for (const row of rows) {
    const discovered = extractLegacyHostFromAssetUrl(row.url, row.key, targetHost);
    if (discovered) oldHostsSet.add(discovered);
    const nextUrl = buildPublicBlobUrl({ s3AccessHost: targetHost }, row.key);
    if (nextUrl !== row.url) {
      stmts.push(db.prepare(`UPDATE ${table} SET url = ? WHERE id = ?`).bind(nextUrl, row.id));
    }
  }
  await flushStatements(db, stmts);
  return {
    hasMore: rows.length === limit,
    updated: stmts.length,
    lastId: rows[rows.length - 1]?.id,
  };
}

export async function runLightStage(db: D1Database, opts: MediaUrlRewriteOptions): Promise<number> {
  const stmts: D1PreparedStatement[] = [];
  const nowIso = new Date().toISOString();

  const rewriteSettingKeys = Object.keys(SETTING_KEY_TO_KIND);
  const settingsPlaceholders = rewriteSettingKeys.map(() => "?").join(", ");
  const usersStmt = db.prepare(
    "SELECT id, avatar_url FROM users WHERE avatar_url IS NOT NULL AND avatar_url != ''",
  );
  const settingsStmt = db
    .prepare(`SELECT key, value_json FROM site_settings WHERE key IN (${settingsPlaceholders})`)
    .bind(...rewriteSettingKeys);
  const friendsStmt = db.prepare("SELECT id, avatar_url FROM friends WHERE avatar_url != ''");

  let usersRes: D1Result<unknown> | undefined;
  let settingsRes: D1Result<unknown> | undefined;
  let friendsRes: D1Result<unknown> | undefined;
  try {
    [usersRes, settingsRes, friendsRes] = await db.batch([usersStmt, settingsStmt, friendsStmt]);
  } catch (err) {
    if (!(err instanceof Error ? err.message : String(err)).includes("no such table: friends")) {
      throw err;
    }
    [usersRes, settingsRes] = await db.batch([usersStmt, settingsStmt]);
  }

  for (const f of (friendsRes?.results ?? []) as Array<{ id: number; avatar_url: string }>) {
    const next = rewriteSingleMediaUrl(f.avatar_url, opts);
    if (next !== f.avatar_url) {
      stmts.push(
        db
          .prepare("UPDATE friends SET avatar_url = ?, updated_at = ? WHERE id = ?")
          .bind(next, nowIso, f.id),
      );
    }
  }

  for (const u of (usersRes?.results ?? []) as Array<{ id: number; avatar_url: string }>) {
    const next = rewriteSingleMediaUrl(u.avatar_url, opts);
    if (next !== u.avatar_url) {
      stmts.push(
        db
          .prepare("UPDATE users SET avatar_url = ?, updated_at = ? WHERE id = ?")
          .bind(next, nowIso, u.id),
      );
    }
  }

  for (const row of (settingsRes?.results ?? []) as Array<{ key: string; value_json: string }>) {
    const kind = SETTING_KEY_TO_KIND[row.key];
    const mode = kind === "site_avatar" || kind === "site_favicon" ? "single" : "text";
    const parsed = safeJsonParse<unknown>(row.value_json, undefined);
    if (parsed === undefined) continue;
    const updated = rewriteJsonValueMediaUrls(parsed, opts, mode);
    if (updated !== parsed) {
      stmts.push(
        db
          .prepare("UPDATE site_settings SET value_json = ?, updated_at = ? WHERE key = ?")
          .bind(JSON.stringify(updated), nowIso, row.key),
      );
    }
  }

  await flushStatements(db, stmts);
  return stmts.length;
}

export async function runMomentsStage(
  db: D1Database,
  offset: number,
  opts: MediaUrlRewriteOptions,
  afterId?: number,
): Promise<{ hasMore: boolean; updated: number; lastId?: number }> {
  const limit = 25;
  const useKeyset = typeof afterId === "number" && Number.isFinite(afterId) && afterId >= 0;
  const rows = await queryAllOrEmpty(() =>
    (useKeyset
      ? db
          .prepare(
            "SELECT id, content_md, rendered_html, media_json, translations_json FROM moments WHERE id > ? ORDER BY id ASC LIMIT ?",
          )
          .bind(Math.floor(afterId), limit)
      : db
          .prepare(
            "SELECT id, content_md, rendered_html, media_json, translations_json FROM moments ORDER BY id ASC LIMIT ? OFFSET ?",
          )
          .bind(limit, offset)
    ).all<{
      id: number;
      content_md: string;
      rendered_html: string;
      media_json: string;
      translations_json: string;
    }>(),
  );
  if (!rows) return { hasMore: false, updated: 0 };

  const stmts: D1PreparedStatement[] = [];
  const nowIso = new Date().toISOString();
  for (const m of rows) {
    const nextMd = rewriteMediaUrlsInText(m.content_md, opts);
    const nextHtml = rewriteMediaUrlsInText(m.rendered_html, opts);
    const parsedMedia = safeJsonParse<unknown>(m.media_json, []);
    const nextMediaVal = rewriteJsonValueMediaUrls(parsedMedia, opts, "single");
    const nextMediaJson =
      nextMediaVal === parsedMedia ? m.media_json : JSON.stringify(nextMediaVal);
    const parsedTr = safeJsonParse<unknown>(m.translations_json, {});
    const nextTrVal = rewriteJsonValueMediaUrls(parsedTr, opts, "text");
    const nextTrJson = nextTrVal === parsedTr ? m.translations_json : JSON.stringify(nextTrVal);

    if (
      nextMd !== m.content_md ||
      nextHtml !== m.rendered_html ||
      nextMediaJson !== m.media_json ||
      nextTrJson !== m.translations_json
    ) {
      stmts.push(
        db
          .prepare(
            "UPDATE moments SET content_md = ?, rendered_html = ?, media_json = ?, translations_json = ?, updated_at = ? WHERE id = ?",
          )
          .bind(nextMd, nextHtml, nextMediaJson, nextTrJson, nowIso, m.id),
      );
    }
  }
  await flushStatements(db, stmts);
  return {
    hasMore: rows.length === limit,
    updated: stmts.length,
    lastId: rows[rows.length - 1]?.id,
  };
}

export async function runCommentsStage(
  db: D1Database,
  offset: number,
  opts: MediaUrlRewriteOptions,
  afterId?: number,
): Promise<{ hasMore: boolean; updated: number; lastId?: number }> {
  const limit = 40;
  const useKeyset = typeof afterId === "number" && Number.isFinite(afterId) && afterId >= 0;
  const rows = await queryAllOrEmpty(() =>
    (useKeyset
      ? db
          .prepare("SELECT id, content FROM comments WHERE id > ? ORDER BY id ASC LIMIT ?")
          .bind(Math.floor(afterId), limit)
      : db
          .prepare("SELECT id, content FROM comments ORDER BY id ASC LIMIT ? OFFSET ?")
          .bind(limit, offset)
    ).all<{ id: number; content: string }>(),
  );
  if (!rows) return { hasMore: false, updated: 0 };

  const stmts: D1PreparedStatement[] = [];
  for (const c of rows) {
    const next = rewriteMediaUrlsInText(c.content, opts);
    if (next !== c.content) {
      stmts.push(db.prepare("UPDATE comments SET content = ? WHERE id = ?").bind(next, c.id));
    }
  }
  await flushStatements(db, stmts);
  return {
    hasMore: rows.length === limit,
    updated: stmts.length,
    lastId: rows[rows.length - 1]?.id,
  };
}

export async function runEntriesStage(
  db: D1Database,
  offset: number,
  opts: MediaUrlRewriteOptions,
  afterId?: number,
): Promise<{ hasMore: boolean; updated: number; lastId?: number }> {
  const limit = 15;
  const useKeyset = typeof afterId === "number" && Number.isFinite(afterId) && afterId >= 0;
  const entriesRes = await (useKeyset
    ? db
        .prepare("SELECT id, cover_image FROM entries WHERE id > ? ORDER BY id ASC LIMIT ?")
        .bind(Math.floor(afterId), limit)
    : db
        .prepare("SELECT id, cover_image FROM entries ORDER BY id ASC LIMIT ? OFFSET ?")
        .bind(limit, offset)
  ).all<{ id: number; cover_image: string | null }>();
  const entries = entriesRes.results ?? [];
  if (entries.length === 0) return { hasMore: false, updated: 0 };

  const stmts: D1PreparedStatement[] = [];
  const nowIso = new Date().toISOString();
  for (const entry of entries) {
    if (entry.cover_image) {
      const nextCover = rewriteSingleMediaUrl(entry.cover_image, opts);
      if (nextCover !== entry.cover_image) {
        stmts.push(
          db
            .prepare("UPDATE entries SET cover_image = ?, updated_at = ? WHERE id = ?")
            .bind(nextCover, nowIso, entry.id),
        );
      }
    }
  }

  const entryIds = entries.map((e) => e.id);
  const placeholders = entryIds.map(() => "?").join(", ");
  const trRes = await db
    .prepare(
      `SELECT id, content_md, rendered_html FROM entry_translations WHERE entry_id IN (${placeholders})`,
    )
    .bind(...entryIds)
    .all<{ id: number; content_md: string; rendered_html: string }>();

  for (const tr of trRes.results ?? []) {
    const nextMd = rewriteMediaUrlsInText(tr.content_md, opts);
    const nextHtml = rewriteMediaUrlsInText(tr.rendered_html, opts);
    if (nextMd !== tr.content_md || nextHtml !== tr.rendered_html) {
      stmts.push(
        db
          .prepare(
            "UPDATE entry_translations SET content_md = ?, rendered_html = ?, updated_at = ? WHERE id = ?",
          )
          .bind(nextMd, nextHtml, nowIso, tr.id),
      );
    }
  }

  await flushStatements(db, stmts);
  return {
    hasMore: entries.length === limit,
    updated: stmts.length,
    lastId: entries[entries.length - 1]?.id,
  };
}
