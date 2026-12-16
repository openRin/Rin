import type {
  MediaAssetDTO,
  MediaCategory,
  MediaReferenceDTO,
  MediaReferenceKind,
} from "@openrin/contracts";
import type { StoredStorageConfig } from "./settings-store.ts";
import { encodeStorageKey } from "./storage.ts";

interface RawMediaRow {
  id: number;
  key: string;
  url: string;
  mime_type: string;
  size_bytes: number;
  storage_backend: "r2" | "s3";
  uploader_id: number | null;
  created_at: string;
}

interface RawEntryCoverRow {
  id: number;
  slug: string;
  cover_image: string | null;
}

interface RawEntryTranslationRow {
  entry_id: number;
  title: string;
  content_md: string;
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

interface RawSettingRow {
  key: string;
  value_json: string;
}

const SETTING_KEY_TO_KIND: Record<string, MediaReferenceKind> = {
  "site.avatar": "site_avatar",
  "site.favicon": "site_favicon",
  "site.footer": "site_footer",
  "friends.notice": "friends_notice",
};

function buildNeedles(asset: RawMediaRow): string[] {
  const candidates = [asset.url, `/blob/${encodeStorageKey(asset.key)}`, asset.key];
  const unique: string[] = [];
  for (const item of candidates) {
    if (item && !unique.includes(item)) {
      unique.push(item);
    }
  }
  return unique;
}

function matchesAny(haystack: string, needles: readonly string[]): boolean {
  if (!haystack) return false;
  for (const needle of needles) {
    if (haystack.includes(needle)) {
      return true;
    }
  }
  return false;
}

function compactExcerpt(raw: string, maxLen = 28): string {
  const clean = raw
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/[#>*`[\]()_~]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return "";
  return clean.length > maxLen ? `${clean.slice(0, maxLen)}…` : clean;
}

export async function listMediaWithReferenceCounts(
  rawDb: D1Database,
  options: { uploaderId?: number; limit?: number } = {},
): Promise<MediaAssetDTO[]> {
  const { items } = await listMediaWithReferenceCountsAndS3(rawDb, options);
  return items;
}

export async function listMediaWithReferenceCountsAndS3(
  rawDb: D1Database,
  options: { uploaderId?: number; limit?: number } = {},
): Promise<{ items: MediaAssetDTO[]; s3Cfg: StoredStorageConfig | null }> {
  const limit = options.limit ?? 200;
  const mediaStmt =
    options.uploaderId !== undefined
      ? rawDb
          .prepare(
            "SELECT id, key, url, mime_type, size_bytes, storage_backend, uploader_id, created_at FROM media_assets WHERE uploader_id = ? ORDER BY id DESC LIMIT ?",
          )
          .bind(options.uploaderId, limit)
      : rawDb
          .prepare(
            "SELECT id, key, url, mime_type, size_bytes, storage_backend, uploader_id, created_at FROM media_assets ORDER BY id DESC LIMIT ?",
          )
          .bind(limit);

  const [
    mediaRes,
    entryCoversRes,
    entryTranslationsRes,
    momentsRes,
    friendsRes,
    usersRes,
    settingsRes,
  ] = await rawDb.batch([
    mediaStmt,
    rawDb.prepare("SELECT id, slug, cover_image FROM entries"),
    rawDb.prepare(
      "SELECT entry_id, title, content_md FROM entry_translations ORDER BY sort_order ASC, id ASC",
    ),
    rawDb.prepare("SELECT id, content_md, media_json, translations_json FROM moments"),
    rawDb.prepare("SELECT id, name, avatar_url FROM friends WHERE avatar_url != ''"),
    rawDb.prepare(
      "SELECT id, username, display_name, avatar_url FROM users WHERE avatar_url IS NOT NULL AND avatar_url != ''",
    ),
    rawDb.prepare(
      "SELECT key, value_json FROM site_settings WHERE key IN ('site.avatar', 'site.favicon', 'site.footer', 'friends.notice', 'storage.s3')",
    ),
  ]);

  const mediaRows = (mediaRes?.results ?? []) as RawMediaRow[];
  const entryCovers = (entryCoversRes?.results ?? []) as RawEntryCoverRow[];
  const entryTranslations = (entryTranslationsRes?.results ?? []) as RawEntryTranslationRow[];
  const momentRows = (momentsRes?.results ?? []) as RawMomentRow[];
  const friendRows = (friendsRes?.results ?? []) as RawFriendRow[];
  const userRows = (usersRes?.results ?? []) as RawUserRow[];
  const settingRows = (settingsRes?.results ?? []) as RawSettingRow[];

  let s3Cfg: StoredStorageConfig | null = null;
  const s3SettingRow = settingRows.find((row) => row.key === "storage.s3");
  if (s3SettingRow?.value_json) {
    try {
      s3Cfg = JSON.parse(s3SettingRow.value_json) as StoredStorageConfig | null;
    } catch {
      s3Cfg = null;
    }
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

  const items = mediaRows.map((row) => {
    const needles = buildNeedles(row);
    const references: MediaReferenceDTO[] = [];
    const matchedEntryIds = new Set<number>();

    for (const entry of entryCovers) {
      if (entry.cover_image && matchesAny(entry.cover_image, needles)) {
        matchedEntryIds.add(entry.id);
      }
    }
    for (const tr of entryTranslations) {
      if (matchesAny(tr.content_md, needles)) {
        matchedEntryIds.add(tr.entry_id);
      }
    }
    for (const entryId of matchedEntryIds) {
      references.push({
        kind: "entry",
        id: entryId,
        label: entryLabelById.get(entryId) ?? `#${entryId}`,
      });
    }

    for (const moment of momentRows) {
      if (
        matchesAny(moment.content_md, needles) ||
        matchesAny(moment.media_json, needles) ||
        matchesAny(moment.translations_json, needles)
      ) {
        references.push({
          kind: "moment",
          id: moment.id,
          label: compactExcerpt(moment.content_md) || `#${moment.id}`,
        });
      }
    }

    for (const friend of friendRows) {
      if (matchesAny(friend.avatar_url, needles)) {
        references.push({
          kind: "friend",
          id: friend.id,
          label: friend.name,
        });
      }
    }

    for (const user of userRows) {
      if (matchesAny(user.avatar_url, needles)) {
        references.push({
          kind: "user_avatar",
          id: user.id,
          label: user.display_name || user.username,
        });
      }
    }

    for (const setting of settingRows) {
      const kind = SETTING_KEY_TO_KIND[setting.key];
      if (kind && matchesAny(setting.value_json, needles)) {
        references.push({
          kind,
          label: setting.key,
        });
      }
    }

    const categories: MediaCategory[] = [];
    if (references.some((ref) => ref.kind === "entry" || ref.kind === "moment")) {
      categories.push("entry");
    }
    if (
      references.some(
        (ref) =>
          ref.kind === "site_avatar" ||
          ref.kind === "site_favicon" ||
          ref.kind === "site_footer" ||
          ref.kind === "user_avatar",
      )
    ) {
      categories.push("branding");
    }

    return {
      id: row.id,
      key: row.key,
      url: row.url,
      mimeType: row.mime_type,
      sizeBytes: row.size_bytes,
      storageBackend: row.storage_backend,
      uploaderId: row.uploader_id,
      createdAt: row.created_at,
      referenceCount: references.length,
      references,
      categories,
    };
  });
  return { items, s3Cfg };
}
