import { BLOG_SETTING_KEYS, type StoredCommentsConfig } from "@openrin/blog-core/contracts";
import { DEFAULT_I18N_SETTINGS, SETTING_KEYS } from "@openrin/core";
import { chunkArray } from "@openrin/db";
import { safeJsonParse } from "@openrin/server/utils";
import { DEFAULT_COMMENTS_CONFIG, normalizeCommentsConfig } from "./settings.ts";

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
}

const HYDRATED_SELECT =
  "SELECT c.id, c.entry_id, c.parent_id, c.user_id, c.guest_name, c.guest_email, c.guest_website, c.content, c.status, c.created_at, " +
  "u.display_name AS user_display_name, u.avatar_url AS user_avatar, u.email AS user_email, u.role AS user_role, " +
  "e.slug AS entry_slug, e.type AS entry_type, " +
  "pc.id AS parent_comment_id, pc.guest_name AS parent_guest_name, pc.guest_email AS parent_guest_email, pc.user_id AS parent_user_id, pc.content AS parent_content, " +
  "pu.display_name AS parent_user_display_name, pu.email AS parent_user_email, pu.role AS parent_user_role " +
  "FROM comments c INNER JOIN entries e ON e.id = c.entry_id " +
  "LEFT JOIN users u ON u.id = c.user_id LEFT JOIN comments pc ON pc.id = c.parent_id LEFT JOIN users pu ON pu.id = pc.user_id ";

export async function loadCommentNotificationSettings(db: D1Database): Promise<{
  commentsCfg: StoredCommentsConfig;
  defaultLocale: string;
}> {
  const res = await db
    .prepare("SELECT key, value_json FROM site_settings WHERE key IN (?, ?)")
    .bind(BLOG_SETTING_KEYS.COMMENTS_CONFIG, SETTING_KEYS.I18N_CONFIG)
    .all<{ key: string; value_json: string }>();
  const map = new Map((res.results ?? []).map((r) => [r.key, r.value_json]));
  const commentsCfg = normalizeCommentsConfig(
    safeJsonParse<Partial<StoredCommentsConfig>>(
      map.get(BLOG_SETTING_KEYS.COMMENTS_CONFIG),
      DEFAULT_COMMENTS_CONFIG,
    ),
  );
  const defaultLocale =
    safeJsonParse<{ defaultLocale?: string }>(
      map.get(SETTING_KEYS.I18N_CONFIG),
      DEFAULT_I18N_SETTINGS,
    ).defaultLocale || DEFAULT_I18N_SETTINGS.defaultLocale;
  return { commentsCfg, defaultLocale };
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
        .prepare(`${HYDRATED_SELECT}WHERE c.id IN (${chunk.map(() => "?").join(", ")})`)
        .bind(...chunk),
    ),
  );
  const rows = commentBatch.flatMap((res) => (res.results ?? []) as HydratedCommentRow[]);
  const entryIds = [...new Set(rows.map((r) => r.entry_id))];
  const titlesByEntry = new Map<number, Array<{ locale: string; title: string }>>();
  if (entryIds.length === 0) return { rows, titlesByEntry };

  const trBatch = await db.batch(
    chunkArray(entryIds, 80).map((chunk) =>
      db
        .prepare(
          `SELECT entry_id, locale, title FROM entry_translations WHERE entry_id IN (${chunk.map(() => "?").join(", ")}) ORDER BY sort_order ASC, id ASC`,
        )
        .bind(...chunk),
    ),
  );
  for (const res of trBatch) {
    for (const tr of (res.results ?? []) as Array<{
      entry_id: number;
      locale: string;
      title: string;
    }>) {
      const list = titlesByEntry.get(tr.entry_id) ?? [];
      list.push({ locale: tr.locale, title: tr.title });
      titlesByEntry.set(tr.entry_id, list);
    }
  }
  return { rows, titlesByEntry };
}
