import type { MediaReferenceDTO } from "@openrin/contracts";
import {
  createAssetMatcher,
  type RawMediaRow,
  type RawSettingRow,
  SETTING_KEY_TO_KIND,
} from "./media-matcher.ts";
import { compactExcerpt } from "./media-refs.ts";

interface RawEntryCoverRow {
  id: number;
  slug: string;
  cover_image: string | null;
}

interface RawEntryTranslationRow {
  entry_id: number;
  title: string;
  body: string;
}

interface RawCommentRow {
  id: number;
  entry_id: number;
  content: string;
}

interface RawMomentRow {
  id: number;
  content_md: string;
  media_json: string;
  translations_json: string;
}

interface RawFriendRow {
  id: number;
  name: string;
  avatar_url: string;
}

interface RawUserRow {
  id: number;
  username: string;
  display_name: string;
  avatar_url: string;
}

export async function scanLegacyMediaReferences(
  rawDb: D1Database,
  mediaRows: readonly RawMediaRow[],
  refsByAsset: MediaReferenceDTO[][],
  hasRefTable: boolean,
): Promise<void> {
  const [entryCoversRes, momentsRes, friendsRes, usersRes, settingsRes, commentsRes] =
    await rawDb.batch([
      rawDb.prepare("SELECT id, slug, cover_image FROM entries"),
      rawDb.prepare("SELECT id, content_md, media_json, translations_json FROM moments"),
      rawDb.prepare("SELECT id, name, avatar_url FROM friends WHERE avatar_url != ''"),
      rawDb.prepare(
        "SELECT id, username, display_name, avatar_url FROM users WHERE avatar_url IS NOT NULL AND avatar_url != ''",
      ),
      rawDb.prepare(
        "SELECT key, value_json FROM site_settings WHERE key IN ('storage.s3', 'site.avatar', 'site.favicon', 'site.footer', 'friends.notice') OR instr(value_json, '/') > 0 OR instr(value_json, '.') > 0",
      ),
      rawDb.prepare(
        "SELECT id, entry_id, content FROM comments WHERE instr(content, '/') > 0 OR instr(content, '.') > 0",
      ),
    ]);

  const entryCovers = (entryCoversRes?.results ?? []) as RawEntryCoverRow[];
  const momentRows = (momentsRes?.results ?? []) as RawMomentRow[];
  const friendRows = (friendsRes?.results ?? []) as RawFriendRow[];
  const userRows = (usersRes?.results ?? []) as RawUserRow[];
  const settingRows = (settingsRes?.results ?? []) as RawSettingRow[];
  const commentRows = (commentsRes?.results ?? []) as RawCommentRow[];

  const entryTranslations: RawEntryTranslationRow[] = [];
  for (let trOffset = 0; ; trOffset += 50) {
    const trRes = await rawDb
      .prepare(
        "SELECT entry_id, title, CASE WHEN content_md != '' THEN content_md ELSE rendered_html END AS body FROM entry_translations ORDER BY sort_order ASC, id ASC LIMIT 50 OFFSET ?",
      )
      .bind(trOffset)
      .all<RawEntryTranslationRow>();
    const chunk = trRes.results ?? [];
    entryTranslations.push(...chunk);
    if (chunk.length < 50) break;
  }

  const entryLabelById = new Map<number, string>();
  for (const tr of entryTranslations) {
    if (!entryLabelById.has(tr.entry_id) && tr.title.trim()) {
      entryLabelById.set(tr.entry_id, tr.title.trim());
    }
  }
  for (const entry of entryCovers) {
    if (!entryLabelById.has(entry.id) && entry.slug) {
      entryLabelById.set(entry.id, entry.slug);
    }
  }

  const scanText = createAssetMatcher(mediaRows);
  const matchedEntryIdsByAsset: Array<Set<number>> = mediaRows.map(() => new Set<number>());
  const matched = new Set<number>();

  for (const entry of entryCovers) {
    if (!entry.cover_image) continue;
    matched.clear();
    scanText(entry.cover_image, matched);
    for (const assetIdx of matched) {
      matchedEntryIdsByAsset[assetIdx]!.add(entry.id);
    }
  }

  for (const tr of entryTranslations) {
    if (!tr.body) continue;
    matched.clear();
    scanText(tr.body, matched);
    for (const assetIdx of matched) {
      matchedEntryIdsByAsset[assetIdx]!.add(tr.entry_id);
    }
  }

  for (let assetIdx = 0; assetIdx < mediaRows.length; assetIdx++) {
    const refs = refsByAsset[assetIdx]!;
    for (const entryId of matchedEntryIdsByAsset[assetIdx]!) {
      refs.push({
        kind: "entry",
        id: entryId,
        label: entryLabelById.get(entryId) ?? `#${entryId}`,
      });
    }
  }

  for (const moment of momentRows) {
    matched.clear();
    scanText(moment.content_md, matched);
    scanText(moment.media_json, matched);
    scanText(moment.translations_json, matched);
    if (matched.size === 0) continue;
    const label = compactExcerpt(moment.content_md) || `#${moment.id}`;
    for (const assetIdx of matched) {
      refsByAsset[assetIdx]!.push({ kind: "moment", id: moment.id, label });
    }
  }

  for (const friend of friendRows) {
    matched.clear();
    scanText(friend.avatar_url, matched);
    for (const assetIdx of matched) {
      refsByAsset[assetIdx]!.push({ kind: "friend", id: friend.id, label: friend.name });
    }
  }

  for (const user of userRows) {
    matched.clear();
    scanText(user.avatar_url, matched);
    if (matched.size === 0) continue;
    const label = user.display_name || user.username;
    for (const assetIdx of matched) {
      refsByAsset[assetIdx]!.push({ kind: "user_avatar", id: user.id, label });
    }
  }

  for (const comment of commentRows) {
    matched.clear();
    scanText(comment.content, matched);
    if (matched.size === 0) continue;
    const label = compactExcerpt(comment.content) || `#${comment.id}`;
    for (const assetIdx of matched) {
      refsByAsset[assetIdx]!.push({ kind: "comment", id: comment.id, label });
    }
  }

  for (const setting of settingRows) {
    if (setting.key === "storage.s3") continue;
    matched.clear();
    scanText(setting.value_json, matched);
    if (matched.size === 0) continue;
    const kind = SETTING_KEY_TO_KIND[setting.key] ?? "setting";
    for (const assetIdx of matched) {
      refsByAsset[assetIdx]!.push({ kind, label: setting.key });
    }
  }

  if (hasRefTable) {
    const backfillStmts: D1PreparedStatement[] = [];
    for (let assetIdx = 0; assetIdx < mediaRows.length; assetIdx++) {
      const row = mediaRows[assetIdx]!;
      for (const ref of refsByAsset[assetIdx]!) {
        backfillStmts.push(
          rawDb
            .prepare(
              "INSERT OR IGNORE INTO media_references (media_key, ref_kind, ref_id, ref_label) VALUES (?, ?, ?, ?)",
            )
            .bind(row.key, ref.kind, ref.id ?? 0, ref.label),
        );
      }
    }
    backfillStmts.push(
      rawDb
        .prepare(
          "INSERT OR REPLACE INTO site_settings (key, value_json, is_public, updated_at) VALUES ('media.refs_indexed', 'true', 0, ?)",
        )
        .bind(new Date().toISOString()),
    );
    for (let i = 0; i < backfillStmts.length; i += 50) {
      await rawDb.batch(backfillStmts.slice(i, i + 50));
    }
  }
}
