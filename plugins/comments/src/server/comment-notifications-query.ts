import { BLOG_SETTING_KEYS, type StoredCommentsConfig } from "@openrin/blog-core/contracts";
import { DEFAULT_I18N_SETTINGS, SETTING_KEYS } from "@openrin/core";
import { chunkArray } from "@openrin/db";
import { safeJsonParse } from "@openrin/server/utils";
import { inPlaceholders } from "./comment-write-helpers.ts";
import { parseCommentsConfigJson } from "./settings.ts";

export interface HydratedCommentRow {
  id: number;
  entry_id: number;
  parent_id: number | null;
  user_id: number | null;
  guest_name: string;
  guest_email: string;
  guest_website: string;
  content: string;
  status: string;
  created_at: string;
  user_display_name: string | null;
  user_avatar: string | null;
  user_email: string | null;
  user_role: string | null;
  entry_slug: string;
  entry_type: string;
  parent_comment_id: number | null;
  parent_guest_name: string | null;
  parent_guest_email: string | null;
  parent_user_id: number | null;
  parent_content: string | null;
  parent_user_display_name: string | null;
  parent_user_email: string | null;
  parent_user_role: string | null;
  entry_titles_json: string | null;
}

const HYDRATED_SELECT =
  "SELECT c.id, c.entry_id, c.parent_id, c.user_id, c.guest_name, c.guest_email, c.guest_website, c.content, c.status, c.created_at, " +
  "u.display_name AS user_display_name, u.avatar_url AS user_avatar, u.email AS user_email, u.role AS user_role, " +
  "e.slug AS entry_slug, e.type AS entry_type, " +
  "pc.id AS parent_comment_id, pc.guest_name AS parent_guest_name, pc.guest_email AS parent_guest_email, pc.user_id AS parent_user_id, pc.content AS parent_content, " +
  "pu.display_name AS parent_user_display_name, pu.email AS parent_user_email, pu.role AS parent_user_role, " +
  "(SELECT json_group_array(json_object('locale', t.locale, 'title', t.title)) FROM " +
  "(SELECT et.locale, et.title FROM entry_translations et WHERE et.entry_id = c.entry_id ORDER BY et.sort_order ASC, et.id ASC) t) AS entry_titles_json " +
  "FROM comments c INNER JOIN entries e ON e.id = c.entry_id " +
  "LEFT JOIN users u ON u.id = c.user_id LEFT JOIN comments pc ON pc.id = c.parent_id LEFT JOIN users pu ON pu.id = pc.user_id ";

function parseNotificationSettings(rows: Array<{ key: string; value_json: string }>): {
  commentsCfg: StoredCommentsConfig;
  defaultLocale: string;
} {
  const map = new Map(rows.map((r) => [r.key, r.value_json]));
  const commentsCfg = parseCommentsConfigJson(map.get(BLOG_SETTING_KEYS.COMMENTS_CONFIG));
  const defaultLocale =
    safeJsonParse<{ defaultLocale?: string }>(
      map.get(SETTING_KEYS.I18N_CONFIG),
      DEFAULT_I18N_SETTINGS,
    ).defaultLocale || DEFAULT_I18N_SETTINGS.defaultLocale;
  return { commentsCfg, defaultLocale };
}

function parseEntryTitlesJson(raw: string | null): Array<{ locale: string; title: string }> {
  if (!raw) return [];
  const parsed = safeJsonParse<unknown>(raw, []);
  if (!Array.isArray(parsed)) return [];
  const titles: Array<{ locale: string; title: string }> = [];
  for (const item of parsed) {
    if (
      item &&
      typeof item === "object" &&
      typeof (item as { locale?: unknown }).locale === "string" &&
      typeof (item as { title?: unknown }).title === "string"
    ) {
      titles.push({
        locale: (item as { locale: string }).locale,
        title: (item as { title: string }).title,
      });
    }
  }
  return titles;
}

export async function loadCommentNotificationBatch(
  db: D1Database,
  commentIds: readonly number[],
): Promise<{
  commentsCfg: StoredCommentsConfig;
  defaultLocale: string;
  rows: HydratedCommentRow[];
  titlesByEntry: Map<number, Array<{ locale: string; title: string }>>;
}> {
  const settingsStmt = db
    .prepare("SELECT key, value_json FROM site_settings WHERE key IN (?, ?)")
    .bind(BLOG_SETTING_KEYS.COMMENTS_CONFIG, SETTING_KEYS.I18N_CONFIG);
  const commentStmts = chunkArray(commentIds, 80).map((chunk) =>
    db.prepare(`${HYDRATED_SELECT}WHERE c.id IN (${inPlaceholders(chunk.length)})`).bind(...chunk),
  );
  const batchRes = await db.batch([settingsStmt, ...commentStmts]);
  const { commentsCfg, defaultLocale } = parseNotificationSettings(
    (batchRes[0]?.results ?? []) as Array<{ key: string; value_json: string }>,
  );
  const rows = batchRes.slice(1).flatMap((res) => (res.results ?? []) as HydratedCommentRow[]);
  const titlesByEntry = new Map<number, Array<{ locale: string; title: string }>>();
  for (const row of rows) {
    if (!titlesByEntry.has(row.entry_id)) {
      titlesByEntry.set(row.entry_id, parseEntryTitlesJson(row.entry_titles_json));
    }
  }
  return { commentsCfg, defaultLocale, rows, titlesByEntry };
}

export async function loadCommentNotificationSettings(db: D1Database): Promise<{
  commentsCfg: StoredCommentsConfig;
  defaultLocale: string;
}> {
  const res = await db
    .prepare("SELECT key, value_json FROM site_settings WHERE key IN (?, ?)")
    .bind(BLOG_SETTING_KEYS.COMMENTS_CONFIG, SETTING_KEYS.I18N_CONFIG)
    .all<{ key: string; value_json: string }>();
  return parseNotificationSettings(res.results ?? []);
}

export async function loadHydratedComments(
  db: D1Database,
  commentIds: readonly number[],
): Promise<{
  rows: HydratedCommentRow[];
  titlesByEntry: Map<number, Array<{ locale: string; title: string }>>;
}> {
  const commentBatch = await db.batch(
    chunkArray(commentIds, 80).map((chunk) =>
      db
        .prepare(`${HYDRATED_SELECT}WHERE c.id IN (${inPlaceholders(chunk.length)})`)
        .bind(...chunk),
    ),
  );
  const rows = commentBatch.flatMap((res) => (res.results ?? []) as HydratedCommentRow[]);
  const titlesByEntry = new Map<number, Array<{ locale: string; title: string }>>();
  for (const row of rows) {
    if (!titlesByEntry.has(row.entry_id)) {
      titlesByEntry.set(row.entry_id, parseEntryTitlesJson(row.entry_titles_json));
    }
  }
  return { rows, titlesByEntry };
}
