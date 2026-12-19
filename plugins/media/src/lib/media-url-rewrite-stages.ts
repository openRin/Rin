import { isMissingTableError } from "@openrin/core";
import { buildPublicBlobUrl } from "@openrin/server/storage";
import { safeJsonParse } from "@openrin/server/utils";
import { SETTING_KEY_TO_KIND } from "./media-live-refs.ts";
import { flushStatements } from "./media-url-rewrite-job.ts";
import {
  extractLegacyHostFromAssetUrl,
  rewriteJsonValueMediaUrls,
  rewriteMediaUrlsInText,
  rewriteSingleMediaUrl,
} from "./media-url-rewrite-utils.ts";

export async function runAssetsOrVariantsStage(
  db: D1Database,
  table: "media_assets" | "media_variants",
  offset: number,
  targetHost: string,
  oldHostsSet: Set<string>,
): Promise<{ hasMore: boolean; updated: number }> {
  const limit = 80;
  let rows: Array<{ id: number; key: string; url: string }> = [];
  try {
    const res = await db
      .prepare(`SELECT id, key, url FROM ${table} ORDER BY id ASC LIMIT ? OFFSET ?`)
      .bind(limit, offset)
      .all<{ id: number; key: string; url: string }>();
    rows = res.results ?? [];
  } catch (err) {
    if (isMissingTableError(err)) return { hasMore: false, updated: 0 };
    throw err;
  }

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
  return { hasMore: rows.length === limit, updated: stmts.length };
}

export async function runLightStage(
  db: D1Database,
  opts: { targetHost: string; oldHosts: string[]; siteOrigin: string },
): Promise<number> {
  const stmts: D1PreparedStatement[] = [];
  const nowIso = new Date().toISOString();

  try {
    const friendsRes = await db
      .prepare("SELECT id, avatar_url FROM friends WHERE avatar_url != ''")
      .all<{ id: number; avatar_url: string }>();
    for (const f of friendsRes.results ?? []) {
      const next = rewriteSingleMediaUrl(f.avatar_url, opts);
      if (next !== f.avatar_url) {
        stmts.push(
          db
            .prepare("UPDATE friends SET avatar_url = ?, updated_at = ? WHERE id = ?")
            .bind(next, nowIso, f.id),
        );
      }
    }
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
  }

  const usersRes = await db
    .prepare("SELECT id, avatar_url FROM users WHERE avatar_url IS NOT NULL AND avatar_url != ''")
    .all<{ id: number; avatar_url: string }>();
  for (const u of usersRes.results ?? []) {
    const next = rewriteSingleMediaUrl(u.avatar_url, opts);
    if (next !== u.avatar_url) {
      stmts.push(
        db
          .prepare("UPDATE users SET avatar_url = ?, updated_at = ? WHERE id = ?")
          .bind(next, nowIso, u.id),
      );
    }
  }

  const rewriteSettingKeys = Object.keys(SETTING_KEY_TO_KIND);
  const settingsPlaceholders = rewriteSettingKeys.map(() => "?").join(", ");
  const settingsRes = await db
    .prepare(`SELECT key, value_json FROM site_settings WHERE key IN (${settingsPlaceholders})`)
    .bind(...rewriteSettingKeys)
    .all<{ key: string; value_json: string }>();
  for (const row of settingsRes.results ?? []) {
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
  opts: { targetHost: string; oldHosts: string[]; siteOrigin: string },
): Promise<{ hasMore: boolean; updated: number }> {
  const limit = 25;
  let rows: Array<{
    id: number;
    content_md: string;
    rendered_html: string;
    media_json: string;
    translations_json: string;
  }> = [];
  try {
    const res = await db
      .prepare(
        "SELECT id, content_md, rendered_html, media_json, translations_json FROM moments ORDER BY id ASC LIMIT ? OFFSET ?",
      )
      .bind(limit, offset)
      .all<{
        id: number;
        content_md: string;
        rendered_html: string;
        media_json: string;
        translations_json: string;
      }>();
    rows = res.results ?? [];
  } catch (err) {
    if (isMissingTableError(err)) return { hasMore: false, updated: 0 };
    throw err;
  }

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
  return { hasMore: rows.length === limit, updated: stmts.length };
}

export async function runCommentsStage(
  db: D1Database,
  offset: number,
  opts: { targetHost: string; oldHosts: string[]; siteOrigin: string },
): Promise<{ hasMore: boolean; updated: number }> {
  const limit = 40;
  let rows: Array<{ id: number; content: string }> = [];
  try {
    const res = await db
      .prepare("SELECT id, content FROM comments ORDER BY id ASC LIMIT ? OFFSET ?")
      .bind(limit, offset)
      .all<{ id: number; content: string }>();
    rows = res.results ?? [];
  } catch (err) {
    if (isMissingTableError(err)) return { hasMore: false, updated: 0 };
    throw err;
  }

  const stmts: D1PreparedStatement[] = [];
  for (const c of rows) {
    const next = rewriteMediaUrlsInText(c.content, opts);
    if (next !== c.content) {
      stmts.push(db.prepare("UPDATE comments SET content = ? WHERE id = ?").bind(next, c.id));
    }
  }
  await flushStatements(db, stmts);
  return { hasMore: rows.length === limit, updated: stmts.length };
}

export async function runEntriesStage(
  db: D1Database,
  offset: number,
  opts: { targetHost: string; oldHosts: string[]; siteOrigin: string },
): Promise<{ hasMore: boolean; updated: number }> {
  const limit = 15;
  const entriesRes = await db
    .prepare("SELECT id, cover_image FROM entries ORDER BY id ASC LIMIT ? OFFSET ?")
    .bind(limit, offset)
    .all<{ id: number; cover_image: string | null }>();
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
  return { hasMore: entries.length === limit, updated: stmts.length };
}
