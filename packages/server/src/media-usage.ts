import type {
  MediaAssetDTO,
  MediaCategory,
  MediaReferenceDTO,
  MediaReferenceKind,
  MediaVariantDTO,
  MediaVariantPreset,
} from "@openrin/contracts";
import type { StoredStorageConfig } from "./settings-store.ts";
import { encodeStorageKey } from "./storage.ts";

interface RawMediaRow {
  id: number;
  key: string;
  url: string;
  mime_type: string;
  size_bytes: number;
  width?: number | null;
  height?: number | null;
  storage_backend: "r2" | "s3";
  uploader_id: number | null;
  created_at: string;
}

interface RawMediaVariantRow {
  id: number;
  asset_id: number;
  preset: string;
  width: number;
  height: number;
  key: string;
  url: string;
  mime_type: string;
  size_bytes: number;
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

const INDEXED_NEEDLE_RE = /^[^\s"'<>()[\]\\`]+\.([a-z0-9]{1,8})$/i;

function buildMinimalNeedles(asset: RawMediaRow): string[] {
  const unique: string[] = [];
  for (const item of [asset.url, `/blob/${encodeStorageKey(asset.key)}`, asset.key]) {
    if (item && !unique.includes(item)) {
      unique.push(item);
    }
  }
  return unique.filter(
    (needle, i) => !unique.some((other, j) => i !== j && needle.includes(other)),
  );
}

function extractBasename(value: string): string {
  const slashIdx = value.lastIndexOf("/");
  return (slashIdx >= 0 ? value.slice(slashIdx + 1) : value).toLowerCase();
}

interface IndexedNeedle {
  assetIdx: number;
  needle: string;
}

function createAssetMatcher(mediaRows: readonly RawMediaRow[]) {
  const extSet = new Set<string>();
  const byBasename = new Map<string, IndexedNeedle[]>();
  const fallbackNeedles: IndexedNeedle[] = [];

  for (let assetIdx = 0; assetIdx < mediaRows.length; assetIdx++) {
    for (const needle of buildMinimalNeedles(mediaRows[assetIdx]!)) {
      const m = INDEXED_NEEDLE_RE.exec(needle);
      if (m) {
        extSet.add(m[1]!.toLowerCase());
        const base = extractBasename(needle);
        const bucket = byBasename.get(base);
        if (bucket) bucket.push({ assetIdx, needle });
        else byBasename.set(base, [{ assetIdx, needle }]);
      } else {
        fallbackNeedles.push({ assetIdx, needle });
      }
    }
  }

  const tokenRe =
    extSet.size > 0
      ? new RegExp(
          `[^\\s"'<>()\\[\\]\\\\\`]+\\.(?:${[...extSet].sort().join("|")})(?![a-z0-9])`,
          "gi",
        )
      : null;

  return function scanText(text: string, matched: Set<number>): void {
    if (!text) return;
    if (tokenRe) {
      tokenRe.lastIndex = 0;
      let match: RegExpExecArray | null = tokenRe.exec(text);
      while (match !== null) {
        const token = match[0];
        const candidates = byBasename.get(extractBasename(token));
        if (candidates) {
          for (const { assetIdx, needle } of candidates) {
            if (!matched.has(assetIdx) && token.includes(needle)) {
              matched.add(assetIdx);
            }
          }
        }
        match = tokenRe.exec(text);
      }
    }
    for (const { assetIdx, needle } of fallbackNeedles) {
      if (!matched.has(assetIdx) && text.includes(needle)) {
        matched.add(assetIdx);
      }
    }
  };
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
  options: { uploaderId?: number; limit?: number; offset?: number } = {},
): Promise<MediaAssetDTO[]> {
  const { items } = await listMediaWithReferenceCountsAndS3(rawDb, options);
  return items;
}

export async function listMediaWithReferenceCountsAndS3(
  rawDb: D1Database,
  options: { uploaderId?: number; limit?: number; offset?: number } = {},
): Promise<{ items: MediaAssetDTO[]; total: number; s3Cfg: StoredStorageConfig | null }> {
  const limit = options.limit ?? 200;
  const offset = Math.max(0, options.offset ?? 0);
  const buildMediaStmt = (includeDimensions: boolean) => {
    const cols = includeDimensions
      ? "id, key, url, mime_type, size_bytes, width, height, storage_backend, uploader_id, created_at"
      : "id, key, url, mime_type, size_bytes, storage_backend, uploader_id, created_at";
    return options.uploaderId !== undefined
      ? rawDb
          .prepare(
            `SELECT ${cols} FROM media_assets WHERE uploader_id = ? ORDER BY id DESC LIMIT ? OFFSET ?`,
          )
          .bind(options.uploaderId, limit, offset)
      : rawDb
          .prepare(`SELECT ${cols} FROM media_assets ORDER BY id DESC LIMIT ? OFFSET ?`)
          .bind(limit, offset);
  };
  const countMediaStmt =
    options.uploaderId !== undefined
      ? rawDb
          .prepare("SELECT COUNT(*) AS total FROM media_assets WHERE uploader_id = ?")
          .bind(options.uploaderId)
      : rawDb.prepare("SELECT COUNT(*) AS total FROM media_assets");

  const baseStmts = [
    rawDb.prepare("SELECT id, slug, cover_image FROM entries"),
    rawDb.prepare(
      "SELECT entry_id, title, CASE WHEN content_md != '' THEN content_md ELSE rendered_html END AS body FROM entry_translations ORDER BY sort_order ASC, id ASC",
    ),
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
  ];

  let mediaRows: RawMediaRow[] = [];
  let total = 0;
  let entryCovers: RawEntryCoverRow[] = [];
  let entryTranslations: RawEntryTranslationRow[] = [];
  let momentRows: RawMomentRow[] = [];
  let friendRows: RawFriendRow[] = [];
  let userRows: RawUserRow[] = [];
  let settingRows: RawSettingRow[] = [];
  let commentRows: RawCommentRow[] = [];
  let variantRows: RawMediaVariantRow[] = [];

  try {
    const [
      mediaRes,
      countRes,
      entryCoversRes,
      entryTranslationsRes,
      momentsRes,
      friendsRes,
      usersRes,
      settingsRes,
      commentsRes,
      variantsRes,
    ] = await rawDb.batch([
      buildMediaStmt(true),
      countMediaStmt,
      ...baseStmts,
      rawDb.prepare(
        "SELECT id, asset_id, preset, width, height, key, url, mime_type, size_bytes, created_at FROM media_variants ORDER BY width ASC",
      ),
    ]);
    mediaRows = (mediaRes?.results ?? []) as RawMediaRow[];
    total = Number(
      (countRes?.results?.[0] as { total?: number } | undefined)?.total ?? mediaRows.length,
    );
    entryCovers = (entryCoversRes?.results ?? []) as RawEntryCoverRow[];
    entryTranslations = (entryTranslationsRes?.results ?? []) as RawEntryTranslationRow[];
    momentRows = (momentsRes?.results ?? []) as RawMomentRow[];
    friendRows = (friendsRes?.results ?? []) as RawFriendRow[];
    userRows = (usersRes?.results ?? []) as RawUserRow[];
    settingRows = (settingsRes?.results ?? []) as RawSettingRow[];
    commentRows = (commentsRes?.results ?? []) as RawCommentRow[];
    variantRows = (variantsRes?.results ?? []) as RawMediaVariantRow[];
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!msg.includes("no such table: media_variants") && !msg.includes("no such column: width")) {
      throw err;
    }
    const [
      mediaRes,
      countRes,
      entryCoversRes,
      entryTranslationsRes,
      momentsRes,
      friendsRes,
      usersRes,
      settingsRes,
      commentsRes,
    ] = await rawDb.batch([buildMediaStmt(false), countMediaStmt, ...baseStmts]);
    mediaRows = (mediaRes?.results ?? []) as RawMediaRow[];
    total = Number(
      (countRes?.results?.[0] as { total?: number } | undefined)?.total ?? mediaRows.length,
    );
    entryCovers = (entryCoversRes?.results ?? []) as RawEntryCoverRow[];
    entryTranslations = (entryTranslationsRes?.results ?? []) as RawEntryTranslationRow[];
    momentRows = (momentsRes?.results ?? []) as RawMomentRow[];
    friendRows = (friendsRes?.results ?? []) as RawFriendRow[];
    userRows = (usersRes?.results ?? []) as RawUserRow[];
    settingRows = (settingsRes?.results ?? []) as RawSettingRow[];
    commentRows = (commentsRes?.results ?? []) as RawCommentRow[];
  }

  let s3Cfg: StoredStorageConfig | null = null;
  const s3SettingRow = settingRows.find((row) => row.key === "storage.s3");
  if (s3SettingRow?.value_json) {
    try {
      s3Cfg = JSON.parse(s3SettingRow.value_json) as StoredStorageConfig | null;
    } catch {
      s3Cfg = null;
    }
  }

  if (mediaRows.length === 0) {
    return { items: [], total, s3Cfg };
  }

  const variantsByAsset = new Map<number, MediaVariantDTO[]>();
  for (const v of variantRows) {
    const list = variantsByAsset.get(v.asset_id) ?? [];
    list.push({
      id: v.id,
      assetId: v.asset_id,
      preset: v.preset as MediaVariantPreset,
      width: v.width,
      height: v.height,
      key: v.key,
      url: v.url,
      mimeType: v.mime_type,
      sizeBytes: v.size_bytes,
      createdAt: v.created_at,
    });
    variantsByAsset.set(v.asset_id, list);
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
  const refsByAsset: MediaReferenceDTO[][] = mediaRows.map(() => []);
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

  const items = mediaRows.map((row, assetIdx) => {
    const references = refsByAsset[assetIdx]!;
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
      width: row.width ?? null,
      height: row.height ?? null,
      storageBackend: row.storage_backend,
      uploaderId: row.uploader_id,
      createdAt: row.created_at,
      referenceCount: references.length,
      references,
      categories,
      variants: variantsByAsset.get(row.id) ?? [],
    };
  });
  return { items, total, s3Cfg };
}
