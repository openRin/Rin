import type {
  MediaAssetDTO,
  MediaCategory,
  MediaReferenceDTO,
  MediaReferenceKind,
  MediaVariantDTO,
  MediaVariantPreset,
} from "@openrin/contracts";
import { batchStatements } from "@openrin/db";
import type { RinEnv } from "@openrin/server";
import { resolveTaskQueue } from "@openrin/server/bindings";
import type { StoredStorageConfig } from "@openrin/server/settings-store";
import { encodeStorageKey } from "@openrin/server/storage";
import { enqueueTask } from "@openrin/server/task-queue";
import { isMissingBlurhashColumnError } from "./media-constants.ts";
import {
  buildLiveRefStatements,
  extractLiveRefsFromBatchResults,
  INDEXED_ONLY_REF_KINDS,
} from "./media-live-refs.ts";

interface RawMediaRow {
  id: number;
  key: string;
  url: string;
  mime_type: string;
  size_bytes: number;
  width?: number | null;
  height?: number | null;
  blurhash?: string | null;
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
interface RawSettingRow {
  key: string;
  value_json: string;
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
  options: {
    uploaderId?: number;
    limit?: number;
    offset?: number;
    env?: RinEnv;
  } = {},
): Promise<{ items: MediaAssetDTO[]; total: number; s3Cfg: StoredStorageConfig | null }> {
  const limit = options.limit ?? 200;
  const offset = Math.max(0, options.offset ?? 0);
  const buildMediaStmt = (includeDimensions: boolean, includeBlurhash: boolean) => {
    const cols = includeDimensions
      ? includeBlurhash
        ? "id, key, url, mime_type, size_bytes, width, height, blurhash, storage_backend, uploader_id, created_at"
        : "id, key, url, mime_type, size_bytes, width, height, storage_backend, uploader_id, created_at"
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
  let hasBlurhashCol = true;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const [mediaRes, countRes, settingsRes] = await rawDb.batch([
        buildMediaStmt(hasDimensionsCol, hasBlurhashCol),
        countMediaStmt,
        settingsStmt,
      ]);
      mediaRows = (mediaRes?.results ?? []) as RawMediaRow[];
      total = Number(
        (countRes?.results?.[0] as { total?: number } | undefined)?.total ?? mediaRows.length,
      );
      initialSettings = (settingsRes?.results ?? []) as RawSettingRow[];
      break;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (hasBlurhashCol && isMissingBlurhashColumnError(err)) {
        hasBlurhashCol = false;
      } else if (hasDimensionsCol && msg.includes("no such column: width")) {
        hasDimensionsCol = false;
        hasBlurhashCol = false;
      } else {
        throw err;
      }
    }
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
      const variantResults = await batchStatements(rawDb, variantStmts, 50);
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
      if (references.some((ref) => ref.kind === "friend" || ref.kind === "friends_notice")) {
        categories.push("friend");
      }

      return {
        id: row.id,
        key: row.key,
        url: row.url,
        mimeType: row.mime_type,
        sizeBytes: row.size_bytes,
        width: row.width ?? null,
        height: row.height ?? null,
        blurhash: row.blurhash || null,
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
    const indexedKindsSql = INDEXED_ONLY_REF_KINDS.map((k) => `'${k}'`).join(", ");
    const stmts: D1PreparedStatement[] = [];
    for (let i = 0; i < allLookupKeys.length; i += CHUNK) {
      const chunk = allLookupKeys.slice(i, i + CHUNK);
      const placeholders = chunk.map(() => "?").join(", ");
      stmts.push(
        rawDb
          .prepare(
            `SELECT media_key, ref_kind, ref_id, ref_label FROM media_references WHERE media_key IN (${placeholders}) AND ref_kind IN (${indexedKindsSql})`,
          )
          .bind(...chunk),
      );
    }
    const { usersStmt, settingsStmt, friendsStmt } = buildLiveRefStatements(rawDb);
    let results: D1Result<unknown>[];
    let usersRes: D1Result<unknown> | undefined;
    let settingsRes: D1Result<unknown> | undefined;
    let friendsRes: D1Result<unknown> | undefined;
    try {
      results = await batchStatements(rawDb, [...stmts, usersStmt, settingsStmt, friendsStmt], 50);
      friendsRes = results.pop();
      settingsRes = results.pop();
      usersRes = results.pop();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!msg.includes("no such table: friends")) {
        throw err;
      }
      results = await batchStatements(rawDb, [...stmts, usersStmt, settingsStmt], 50);
      settingsRes = results.pop();
      usersRes = results.pop();
    }

    const seenPerAsset = mediaRows.map(() => new Set<string>());
    const pushRef = (
      mediaKey: string,
      refKind: MediaReferenceKind,
      refId: number,
      refLabel: string,
    ) => {
      const assetIdxs = keyToAssetIdxs.get(mediaKey);
      if (!assetIdxs) return;
      const dedupeKey = `${refKind}:${refId}:${refLabel}`;
      for (const assetIdx of assetIdxs) {
        if (seenPerAsset[assetIdx]!.has(dedupeKey)) continue;
        seenPerAsset[assetIdx]!.add(dedupeKey);
        refsByAsset[assetIdx]!.push({
          kind: refKind,
          ...(refId > 0 ? { id: refId } : {}),
          label: refLabel,
        });
      }
    };

    for (const res of results) {
      for (const r of (res.results ?? []) as Array<{
        media_key: string;
        ref_kind: MediaReferenceKind;
        ref_id: number;
        ref_label: string;
      }>) {
        pushRef(r.media_key, r.ref_kind, r.ref_id, r.ref_label);
      }
    }
    for (const liveRef of extractLiveRefsFromBatchResults(usersRes, settingsRes, friendsRes)) {
      pushRef(liveRef.mediaKey, liveRef.kind, liveRef.id, liveRef.label);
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
        await enqueueTask(options.env, {
          type: "media:backfill-refs",
          data: { stage: "light", offset: 0 },
        });
      }
    }
    await queryMediaReferencesForPage();
    return buildAssetOutput();
  }

  const { scanLegacyMediaReferences } = await import("./media-listing-legacy.ts");
  await scanLegacyMediaReferences(rawDb, mediaRows, refsByAsset, hasRefTable);
  return buildAssetOutput();
}
