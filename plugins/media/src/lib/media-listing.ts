import type {
  MediaAssetDTO,
  MediaCategory,
  MediaReferenceDTO,
  MediaReferenceKind,
  MediaVariantDTO,
} from "@openrin/contracts";
import { batchStatements, chunkArray, type TableRow } from "@openrin/db";
import type { RinEnv } from "@openrin/server";
import { resolveTaskQueue } from "@openrin/server/bindings";
import type { StoredStorageConfig } from "@openrin/server/settings-store";
import { encodeStorageKey } from "@openrin/server/storage";
import { createBackgroundJob } from "@openrin/server/task-manager";
import { enqueueTask } from "@openrin/server/task-queue";
import { safeJsonParse } from "@openrin/server/utils";
import { toMediaVariantDto } from "./media-compress-job.ts";
import { isMissingBlurhashColumnError, toMediaDto } from "./media-constants.ts";
import {
  extractLiveRefsFromBatchResults,
  INDEXED_ONLY_REF_KINDS,
  runLiveRefBatchWithContributors,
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
interface RawSettingRow {
  key: string;
  value_json: string;
}

const BRANDING_REF_KINDS = new Set<MediaReferenceKind>([
  "site_avatar",
  "site_favicon",
  "site_footer",
  "user_avatar",
]);

function deriveAssetCategories(references: readonly MediaReferenceDTO[]): MediaCategory[] {
  const categories: MediaCategory[] = [];
  if (references.some((ref) => ref.kind === "entry" || ref.kind === "moment")) {
    categories.push("entry");
  }
  if (references.some((ref) => BRANDING_REF_KINDS.has(ref.kind))) {
    categories.push("branding");
  }
  if (references.some((ref) => ref.kind === "friend" || ref.kind === "friends_notice")) {
    categories.push("friend");
  }
  return categories;
}

function collectAssetLookupKeys(mediaRows: readonly RawMediaRow[]) {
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
  return { keyToAssetIdxs, allLookupKeys };
}

function buildVariantStatements(rawDb: D1Database, mediaRows: readonly RawMediaRow[]) {
  return chunkArray(
    mediaRows.map((r) => r.id),
    80,
  ).map((chunk) =>
    rawDb
      .prepare(
        `SELECT id, asset_id, preset, width, height, key, url, mime_type, size_bytes, created_at FROM media_variants WHERE asset_id IN (${chunk.map(() => "?").join(", ")})`,
      )
      .bind(...chunk),
  );
}

function collectVariantsFromResults(
  variantResults: readonly D1Result<unknown>[],
  variantsByAsset: Map<number, MediaVariantDTO[]>,
): void {
  for (const res of variantResults) {
    for (const v of (res.results ?? []) as TableRow<"media_variants">[]) {
      const list = variantsByAsset.get(v.asset_id) ?? [];
      list.push(toMediaVariantDto(v));
      variantsByAsset.set(v.asset_id, list);
    }
  }
  for (const list of variantsByAsset.values()) {
    if (list.length > 1) list.sort((a, b) => a.width - b.width);
  }
}

async function queryPageMediaReferencesAndVariants(
  rawDb: D1Database,
  mediaRows: readonly RawMediaRow[],
  refsByAsset: MediaReferenceDTO[][],
  variantsByAsset: Map<number, MediaVariantDTO[]> | null,
): Promise<void> {
  const { keyToAssetIdxs, allLookupKeys } = collectAssetLookupKeys(mediaRows);
  const variantStmts = variantsByAsset ? buildVariantStatements(rawDb, mediaRows) : [];
  if (allLookupKeys.length === 0 && variantStmts.length === 0) return;

  const indexedKindsSql = INDEXED_ONLY_REF_KINDS.map((k) => `'${k}'`).join(", ");
  const refStmts = chunkArray(allLookupKeys, 80).map((chunk) =>
    rawDb
      .prepare(
        `SELECT media_key, ref_kind, ref_id, ref_label FROM media_references WHERE media_key IN (${chunk.map(() => "?").join(", ")}) AND ref_kind IN (${indexedKindsSql})`,
      )
      .bind(...chunk),
  );
  let includeVariants = variantStmts.length > 0;
  let results: D1Result<unknown>[] = [];
  let coreOffset = 0;
  let contributorRefs: Array<{
    mediaKey: string;
    kind: MediaReferenceKind;
    id: number;
    label: string;
  }> = [];

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const activeVariantStmts = includeVariants ? variantStmts : [];
    const activeRefStmts = allLookupKeys.length > 0 ? refStmts : [];
    if (allLookupKeys.length === 0) {
      if (activeVariantStmts.length === 0) return;
      try {
        results = await batchStatements(rawDb, activeVariantStmts, 50);
        break;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (includeVariants && msg.includes("no such table: media_variants")) {
          includeVariants = false;
          continue;
        }
        throw err;
      }
    }
    const prefixStmts = [...activeVariantStmts, ...activeRefStmts];
    try {
      const batchRes = await runLiveRefBatchWithContributors(rawDb, prefixStmts);
      results = batchRes.results;
      coreOffset = batchRes.coreOffset;
      contributorRefs = batchRes.contributorRefs;
      break;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (includeVariants && msg.includes("no such table: media_variants")) {
        includeVariants = false;
        continue;
      }
      throw err;
    }
  }

  let cursor = 0;
  if (includeVariants && variantsByAsset) {
    collectVariantsFromResults(results.slice(0, variantStmts.length), variantsByAsset);
    cursor = variantStmts.length;
  }
  if (allLookupKeys.length === 0) return;

  const refEnd = cursor + refStmts.length;
  const refResults = results.slice(cursor, refEnd);
  const usersRes = results[coreOffset];
  const settingsRes = results[coreOffset + 1];

  const seenPerAsset = mediaRows.map(() => new Set<string>());
  const pushRef = (key: string, kind: MediaReferenceKind, id: number, label: string) => {
    const assetIdxs = keyToAssetIdxs.get(key);
    if (!assetIdxs) return;
    const dedupeKey = `${kind}:${id}:${label}`;
    for (const idx of assetIdxs) {
      if (seenPerAsset[idx]!.has(dedupeKey)) continue;
      seenPerAsset[idx]!.add(dedupeKey);
      refsByAsset[idx]!.push({ kind, ...(id > 0 ? { id } : {}), label });
    }
  };

  for (const res of refResults) {
    for (const r of (res.results ?? []) as Array<{
      media_key: string;
      ref_kind: MediaReferenceKind;
      ref_id: number;
      ref_label: string;
    }>) {
      pushRef(r.media_key, r.ref_kind, r.ref_id, r.ref_label);
    }
  }
  for (const live of extractLiveRefsFromBatchResults(usersRes, settingsRes)) {
    pushRef(live.mediaKey, live.kind, live.id, live.label);
  }
  for (const live of contributorRefs) {
    pushRef(live.mediaKey, live.kind, live.id, live.label);
  }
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
    const extraCols = includeDimensions
      ? includeBlurhash
        ? "width, height, blurhash, "
        : "width, height, "
      : "";
    const cols = `id, key, url, mime_type, size_bytes, ${extraCols}storage_backend, uploader_id, created_at`;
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

  const s3SettingRow = initialSettings.find((row) => row.key === "storage.s3");
  const s3Cfg = s3SettingRow?.value_json
    ? safeJsonParse<StoredStorageConfig | null>(s3SettingRow.value_json, null)
    : null;

  if (mediaRows.length === 0) {
    return { items: [], total, s3Cfg };
  }

  const variantsByAsset = new Map<number, MediaVariantDTO[]>();
  const refsIndexedRow = initialSettings.find((row) => row.key === "media.refs_indexed");
  const isRefsIndexed = refsIndexedRow?.value_json === "true" || refsIndexedRow?.value_json === "1";

  const refsByAsset: MediaReferenceDTO[][] = mediaRows.map(() => []);
  const buildAssetOutput = () => ({
    items: mediaRows.map((row, assetIdx) => {
      const references = refsByAsset[assetIdx]!;
      return {
        ...toMediaDto(row),
        referenceCount: references.length,
        references,
        categories: deriveAssetCategories(references),
        variants: variantsByAsset.get(row.id) ?? [],
      };
    }),
    total,
    s3Cfg,
  });

  if (isRefsIndexed) {
    await queryPageMediaReferencesAndVariants(
      rawDb,
      mediaRows,
      refsByAsset,
      hasDimensionsCol ? variantsByAsset : null,
    );
    return buildAssetOutput();
  }

  let hasRefTable = false;
  try {
    await rawDb.prepare("SELECT 1 FROM media_references LIMIT 1").first();
    hasRefTable = true;
  } catch {
    hasRefTable = false;
  }

  if (hasRefTable && total > 20) {
    if (options.env && resolveTaskQueue(options.env)) {
      const backfillRow = initialSettings.find((row) => row.key === "media.refs_backfilling");
      const startedMs = backfillRow?.value_json ? Date.parse(backfillRow.value_json) : Number.NaN;
      if (!(Number.isFinite(startedMs) && Date.now() - startedMs < 5 * 60 * 1000)) {
        const nowIso = new Date().toISOString();
        const requestedId = crypto.randomUUID();
        const job = await createBackgroundJob(rawDb, {
          id: requestedId,
          type: "media:backfill-refs",
          pluginId: "media",
          title: "adminMedia.taskBackfillRefs",
          permission: "site:manage",
          dedupeKey: "media:backfill-refs",
          total: 1,
          status: "queued",
          phase: "adminMedia.backfillStageLight",
          retryable: false,
          cacheScope: "none",
          meta: {
            reason: "adminMedia.taskBackfillRefsReason",
            summary: "adminMedia.taskBackfillRefsRunning",
            summaryParams: { scanned: 0, refs: 0 },
          },
          supersedeActive: false,
        }).catch(() => null);
        if (job && job.id !== requestedId) {
          await queryPageMediaReferencesAndVariants(
            rawDb,
            mediaRows,
            refsByAsset,
            hasDimensionsCol ? variantsByAsset : null,
          );
          return buildAssetOutput();
        }
        await rawDb
          .prepare(
            "INSERT OR REPLACE INTO site_settings (key, value_json, is_public, updated_at) VALUES ('media.refs_backfilling', ?, 0, ?)",
          )
          .bind(nowIso, nowIso)
          .run()
          .catch(() => {});
        await enqueueTask(options.env, {
          type: "media:backfill-refs",
          data: { stage: "light", offset: 0, scannedRecords: 0, indexedRefs: 0 },
          ...(job ? { _job: { id: job.id, generation: job.generation, managed: true } } : {}),
        });
      }
    }
    await queryPageMediaReferencesAndVariants(
      rawDb,
      mediaRows,
      refsByAsset,
      hasDimensionsCol ? variantsByAsset : null,
    );
    return buildAssetOutput();
  }

  if (hasDimensionsCol) {
    const variantStmts = buildVariantStatements(rawDb, mediaRows);
    try {
      const variantResults = await batchStatements(rawDb, variantStmts, 50);
      collectVariantsFromResults(variantResults, variantsByAsset);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!msg.includes("no such table: media_variants")) {
        throw err;
      }
    }
  }

  const { scanLegacyMediaReferences } = await import("./media-listing-legacy.ts");
  await scanLegacyMediaReferences(rawDb, mediaRows, refsByAsset, hasRefTable);
  return buildAssetOutput();
}
