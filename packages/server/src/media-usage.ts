import type {
  MediaAssetDTO,
  MediaCategory,
  MediaReferenceDTO,
  MediaReferenceKind,
  MediaVariantDTO,
  MediaVariantPreset,
} from "@openrin/contracts";
import { resolveTaskQueue } from "./cf-bindings.ts";
import type { RinEnv } from "./env.ts";
import type { StoredStorageConfig } from "./settings-store.ts";
import { encodeStorageKey } from "./storage.ts";
import { enqueueOrRunTask, type WaitUntilContext } from "./task-queue.ts";

export { runMediaRefsBackfillChunk } from "./media-usage-backfill.ts";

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

export function compactExcerpt(raw: string, maxLen = 28): string {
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

const MEDIA_EXT_PATTERN =
  "png|jpe?g|gif|webp|avif|svg|ico|bmp|tiff?|mp4|webm|mp3|ogg|wav|pdf|octetstream";
const BLOB_REF_RE = /\/blob\/([^\s"'<>()[\]\\`?#]+)/gi;
const URL_MEDIA_REF_RE = new RegExp(
  `https?:\\/\\/[^\\s"'<>()\\[\\]\\\\\`?#]+\\.(?:${MEDIA_EXT_PATTERN})(?:\\?[^\\s"'<>()\\[\\]\\\\\`#]*)?`,
  "gi",
);
const UPLOADS_KEY_REF_RE = /(?:^|[\s"'(=])((?:[a-z0-9_-]+\/)*uploads\/[^\s"'<>()[\]\\`?#]+)/gi;

export function extractReferencedMediaKeys(texts: Iterable<string | null | undefined>): string[] {
  const keys = new Set<string>();
  const addDecodedPath = (rawPath: string) => {
    const clean = rawPath.replace(/^\/+/, "");
    if (!clean) return;
    keys.add(clean);
    try {
      const decoded = decodeURIComponent(clean);
      if (decoded) keys.add(decoded);
    } catch {
      // Keep raw path when percent-encoding is malformed
    }
  };

  for (const raw of texts) {
    if (!raw) continue;

    BLOB_REF_RE.lastIndex = 0;
    let m: RegExpExecArray | null = BLOB_REF_RE.exec(raw);
    while (m !== null) {
      if (m[1]) {
        keys.add(`/blob/${m[1]}`);
        addDecodedPath(m[1]);
      }
      m = BLOB_REF_RE.exec(raw);
    }

    URL_MEDIA_REF_RE.lastIndex = 0;
    m = URL_MEDIA_REF_RE.exec(raw);
    while (m !== null) {
      const fullUrl = m[0];
      keys.add(fullUrl);
      const qIdx = fullUrl.indexOf("?");
      if (qIdx >= 0) {
        keys.add(fullUrl.slice(0, qIdx));
      }
      try {
        const parsed = new URL(fullUrl);
        addDecodedPath(parsed.pathname);
      } catch {
        // Ignore unparseable URL
      }
      m = URL_MEDIA_REF_RE.exec(raw);
    }

    UPLOADS_KEY_REF_RE.lastIndex = 0;
    m = UPLOADS_KEY_REF_RE.exec(raw);
    while (m !== null) {
      if (m[1]) {
        keys.add(m[1]);
        keys.add(`/blob/${m[1]}`);
      }
      m = UPLOADS_KEY_REF_RE.exec(raw);
    }
  }
  return [...keys];
}

export function prepareMediaRefSyncStatements(
  rawDb: D1Database,
  refKind: MediaReferenceKind,
  refId: number,
  refLabel: string,
  texts: Iterable<string | null | undefined>,
): D1PreparedStatement[] {
  const stmts: D1PreparedStatement[] = [
    rawDb
      .prepare("DELETE FROM media_references WHERE ref_kind = ? AND ref_id = ?")
      .bind(refKind, refId),
  ];
  const keys = extractReferencedMediaKeys(texts);
  for (const key of keys) {
    stmts.push(
      rawDb
        .prepare(
          "INSERT OR IGNORE INTO media_references (media_key, ref_kind, ref_id, ref_label) VALUES (?, ?, ?, ?)",
        )
        .bind(key, refKind, refId, refLabel),
    );
  }
  return stmts;
}

export async function syncMediaReferencesSafe(
  rawDb: D1Database,
  refKind: MediaReferenceKind,
  refId: number,
  refLabel: string,
  texts: Iterable<string | null | undefined>,
): Promise<void> {
  try {
    const stmts = prepareMediaRefSyncStatements(rawDb, refKind, refId, refLabel, texts);
    const CHUNK = 50;
    for (let i = 0; i < stmts.length; i += CHUNK) {
      const slice = stmts.slice(i, i + CHUNK);
      if (slice.length === 1) await slice[0]!.run();
      else await rawDb.batch(slice);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!msg.includes("no such table: media_references")) {
      throw err;
    }
  }
}

export async function listMediaWithReferenceCountsAndS3(
  rawDb: D1Database,
  options: {
    uploaderId?: number;
    limit?: number;
    offset?: number;
    env?: RinEnv;
    executionCtx?: WaitUntilContext;
  } = {},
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
  const settingsStmt = rawDb.prepare(
    "SELECT key, value_json FROM site_settings WHERE key IN ('storage.s3', 'media.refs_indexed', 'media.refs_backfilling')",
  );

  let mediaRows: RawMediaRow[] = [];
  let total = 0;
  let initialSettings: RawSettingRow[] = [];
  let hasDimensionsCol = true;

  try {
    const [mediaRes, countRes, settingsRes] = await rawDb.batch([
      buildMediaStmt(true),
      countMediaStmt,
      settingsStmt,
    ]);
    mediaRows = (mediaRes?.results ?? []) as RawMediaRow[];
    total = Number(
      (countRes?.results?.[0] as { total?: number } | undefined)?.total ?? mediaRows.length,
    );
    initialSettings = (settingsRes?.results ?? []) as RawSettingRow[];
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!msg.includes("no such column: width")) {
      throw err;
    }
    hasDimensionsCol = false;
    const [mediaRes, countRes, settingsRes] = await rawDb.batch([
      buildMediaStmt(false),
      countMediaStmt,
      settingsStmt,
    ]);
    mediaRows = (mediaRes?.results ?? []) as RawMediaRow[];
    total = Number(
      (countRes?.results?.[0] as { total?: number } | undefined)?.total ?? mediaRows.length,
    );
    initialSettings = (settingsRes?.results ?? []) as RawSettingRow[];
  }

  let s3Cfg: StoredStorageConfig | null = null;
  const s3SettingRow = initialSettings.find((row) => row.key === "storage.s3");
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

  // Fetch media_variants ONLY for the returned page of mediaRows
  const variantsByAsset = new Map<number, MediaVariantDTO[]>();
  if (hasDimensionsCol) {
    const assetIds = mediaRows.map((r) => r.id);
    const CHUNK = 80;
    const variantStmts: D1PreparedStatement[] = [];
    for (let i = 0; i < assetIds.length; i += CHUNK) {
      const chunk = assetIds.slice(i, i + CHUNK);
      const placeholders = chunk.map(() => "?").join(", ");
      variantStmts.push(
        rawDb
          .prepare(
            `SELECT id, asset_id, preset, width, height, key, url, mime_type, size_bytes, created_at FROM media_variants WHERE asset_id IN (${placeholders}) ORDER BY width ASC`,
          )
          .bind(...chunk),
      );
    }
    try {
      const variantResults =
        variantStmts.length === 1
          ? [await variantStmts[0]!.all()]
          : await rawDb.batch(variantStmts);
      for (const res of variantResults) {
        for (const v of (res.results ?? []) as RawMediaVariantRow[]) {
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
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!msg.includes("no such table: media_variants")) {
        throw err;
      }
    }
  }

  const refsIndexedRow = initialSettings.find((row) => row.key === "media.refs_indexed");
  const isRefsIndexed = refsIndexedRow?.value_json === "true" || refsIndexedRow?.value_json === "1";

  const refsByAsset: MediaReferenceDTO[][] = mediaRows.map(() => []);
  const buildAssetOutput = () => {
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
  };

  // Fast O(M) lookup using media_references table
  const queryMediaReferencesForPage = async () => {
    const keyToAssetIdxs = new Map<string, number[]>();
    const allLookupKeys: string[] = [];
    for (let assetIdx = 0; assetIdx < mediaRows.length; assetIdx++) {
      const row = mediaRows[assetIdx]!;
      for (const candidate of [row.key, row.url, `/blob/${encodeStorageKey(row.key)}`]) {
        if (!candidate) continue;
        const list = keyToAssetIdxs.get(candidate);
        if (list) {
          if (!list.includes(assetIdx)) list.push(assetIdx);
        } else {
          keyToAssetIdxs.set(candidate, [assetIdx]);
          allLookupKeys.push(candidate);
        }
      }
    }
    if (allLookupKeys.length === 0) return;

    const CHUNK = 80;
    const stmts: D1PreparedStatement[] = [];
    for (let i = 0; i < allLookupKeys.length; i += CHUNK) {
      const chunk = allLookupKeys.slice(i, i + CHUNK);
      const placeholders = chunk.map(() => "?").join(", ");
      stmts.push(
        rawDb
          .prepare(
            `SELECT media_key, ref_kind, ref_id, ref_label FROM media_references WHERE media_key IN (${placeholders})`,
          )
          .bind(...chunk),
      );
    }
    const results = stmts.length === 1 ? [await stmts[0]!.all()] : await rawDb.batch(stmts);
    const seenPerAsset = mediaRows.map(() => new Set<string>());
    for (const res of results) {
      for (const r of (res.results ?? []) as Array<{
        media_key: string;
        ref_kind: MediaReferenceKind;
        ref_id: number;
        ref_label: string;
      }>) {
        const assetIdxs = keyToAssetIdxs.get(r.media_key);
        if (!assetIdxs) continue;
        const dedupeKey = `${r.ref_kind}:${r.ref_id}:${r.ref_label}`;
        for (const assetIdx of assetIdxs) {
          if (seenPerAsset[assetIdx]!.has(dedupeKey)) continue;
          seenPerAsset[assetIdx]!.add(dedupeKey);
          refsByAsset[assetIdx]!.push({
            kind: r.ref_kind,
            ...(r.ref_id > 0 ? { id: r.ref_id } : {}),
            label: r.ref_label,
          });
        }
      }
    }
  };

  if (isRefsIndexed) {
    await queryMediaReferencesForPage();
    return buildAssetOutput();
  }

  let hasRefTable = false;
  let trCount = 0;
  try {
    const [refCheck, trCountRes] = await rawDb.batch([
      rawDb.prepare("SELECT 1 FROM media_references LIMIT 1"),
      rawDb.prepare("SELECT COUNT(*) AS cnt FROM entry_translations"),
    ]);
    void refCheck;
    hasRefTable = true;
    trCount = Number((trCountRes?.results?.[0] as { cnt?: number } | undefined)?.cnt ?? 0);
  } catch {
    hasRefTable = false;
  }

  // If DB is non-trivial (>20 translations) and not yet backfilled, avoid pulling large tables in one request:
  // read media_references immediately and trigger a chunked queue backfill when TASK_QUEUE is bound.
  if (hasRefTable && trCount > 20) {
    if (options.env && resolveTaskQueue(options.env)) {
      const backfillRow = initialSettings.find((row) => row.key === "media.refs_backfilling");
      const startedMs = backfillRow?.value_json ? Date.parse(backfillRow.value_json) : Number.NaN;
      const isFreshBackfill = Number.isFinite(startedMs) && Date.now() - startedMs < 5 * 60 * 1000;
      if (!isFreshBackfill) {
        const nowIso = new Date().toISOString();
        await rawDb
          .prepare(
            "INSERT OR REPLACE INTO site_settings (key, value_json, is_public, updated_at) VALUES ('media.refs_backfilling', ?, 0, ?)",
          )
          .bind(nowIso, nowIso)
          .run()
          .catch(() => {});
        await enqueueOrRunTask(
          options.env,
          options.executionCtx,
          { type: "media:backfill-refs", data: { offset: 0 } },
          async () => {},
        );
      }
    }
    await queryMediaReferencesForPage();
    return buildAssetOutput();
  }

  // Legacy / small-DB scan (chunked entry_translations to stay well within D1 limits)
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

  // If media_references exists and DB is small, backfill it and enable fast path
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

  return buildAssetOutput();
}
