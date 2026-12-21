import { isMissingTableError } from "@openrin/blog-core/fast-reader";
import { SETTING_KEYS } from "@openrin/core";
import { batchStatements, chunkArray } from "@openrin/db";
import type { RinEnv } from "@openrin/server";
import type { StoredStorageConfig } from "@openrin/server/settings-store";
import { deleteStorageObjectsBatch, encodeStorageKey } from "@openrin/server/storage";
import { safeJsonParse } from "@openrin/server/utils";
import {
  buildLiveRefStatements,
  extractLiveRefsFromBatchResults,
  INDEXED_ONLY_REF_KINDS,
} from "./media-live-refs.ts";

export const MEDIA_BATCH_DELETE_TASK = "media:batch-delete";
export const MEDIA_BATCH_DELETE_CHUNK = 40;

export interface MediaBatchDeleteResult {
  deletedCount: number;
  deletedIds: number[];
  freedBytes: number;
}

export interface MediaAssetDeleteCandidate {
  id: number;
  key: string;
  url: string;
  size_bytes: number;
  storage_backend: "r2" | "s3";
}

export async function deleteMediaAssetsChunk(
  rawDb: D1Database,
  env: RinEnv,
  assetIds: readonly number[],
  options?: { uploaderId?: number; preloadedAssets?: readonly MediaAssetDeleteCandidate[] },
): Promise<MediaBatchDeleteResult> {
  const uniqueIds = [...new Set(assetIds)].filter((id) => Number.isInteger(id) && id > 0);
  if (uniqueIds.length === 0) {
    return { deletedCount: 0, deletedIds: [], freedBytes: 0 };
  }

  const uploaderId = options?.uploaderId;
  const s3Stmt = rawDb
    .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
    .bind(SETTING_KEYS.STORAGE_S3);

  let matchedAssets: MediaAssetDeleteCandidate[] = [];
  let rawS3Json: string | undefined;

  if (options?.preloadedAssets) {
    const allowedIds = new Set(uniqueIds);
    matchedAssets = options.preloadedAssets.filter((a) => allowedIds.has(a.id));
    if (matchedAssets.length === 0) {
      return { deletedCount: 0, deletedIds: [], freedBytes: 0 };
    }
    const matchedIds = matchedAssets.map((a) => a.id);
    const variantStmts = chunkArray(matchedIds, 80).map((chunk) =>
      rawDb
        .prepare(
          `SELECT asset_id, key FROM media_variants WHERE asset_id IN (${chunk.map(() => "?").join(", ")})`,
        )
        .bind(...chunk),
    );
    const needS3 = matchedAssets.some((asset) => asset.storage_backend === "s3");
    const preStmts = needS3 ? [s3Stmt, ...variantStmts] : variantStmts;
    let preResults: D1Result<unknown>[] = [];
    try {
      preResults = preStmts.length > 0 ? await batchStatements(rawDb, preStmts, 50) : [];
    } catch (err) {
      if (!isMissingTableError(err)) throw err;
      if (needS3) {
        preResults = [await s3Stmt.all()];
      }
    }
    if (needS3) {
      rawS3Json = (preResults[0]?.results?.[0] as { value_json?: string } | undefined)?.value_json;
    }
    const variantResults = needS3 ? preResults.slice(1) : preResults;
    return finalizeDeleteMediaAssets(rawDb, env, matchedAssets, variantResults, rawS3Json);
  }

  const chunks = chunkArray(uniqueIds, 80);
  const assetStmts = chunks.map((chunk) => {
    const placeholders = chunk.map(() => "?").join(", ");
    const args = uploaderId !== undefined ? [...chunk, uploaderId] : chunk;
    return rawDb
      .prepare(
        `SELECT id, key, url, size_bytes, storage_backend FROM media_assets WHERE id IN (${placeholders})${uploaderId !== undefined ? " AND uploader_id = ?" : ""}`,
      )
      .bind(...args);
  });

  const lookupResults = await batchStatements(rawDb, [...assetStmts, s3Stmt], 50);
  for (let i = 0; i < assetStmts.length; i++) {
    for (const row of (lookupResults[i]?.results ?? []) as MediaAssetDeleteCandidate[]) {
      matchedAssets.push(row);
    }
  }

  if (matchedAssets.length === 0) {
    return { deletedCount: 0, deletedIds: [], freedBytes: 0 };
  }

  const matchedIds = matchedAssets.map((asset) => asset.id);
  let variantResults: D1Result<unknown>[] = [];
  try {
    variantResults = await batchStatements(
      rawDb,
      chunkArray(matchedIds, 80).map((chunk) =>
        rawDb
          .prepare(
            `SELECT asset_id, key FROM media_variants WHERE asset_id IN (${chunk.map(() => "?").join(", ")})`,
          )
          .bind(...chunk),
      ),
      50,
    );
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
  }

  rawS3Json = (
    lookupResults[lookupResults.length - 1]?.results?.[0] as { value_json?: string } | undefined
  )?.value_json;
  return finalizeDeleteMediaAssets(rawDb, env, matchedAssets, variantResults, rawS3Json);
}

async function finalizeDeleteMediaAssets(
  rawDb: D1Database,
  env: RinEnv,
  matchedAssets: readonly MediaAssetDeleteCandidate[],
  variantResults: readonly D1Result<unknown>[],
  rawS3Json: string | undefined,
): Promise<MediaBatchDeleteResult> {
  const matchedIds = matchedAssets.map((asset) => asset.id);
  const variantsByAsset = new Map<number, string[]>();
  for (const res of variantResults) {
    for (const row of (res?.results ?? []) as Array<{ asset_id: number; key: string }>) {
      const list = variantsByAsset.get(row.asset_id) ?? [];
      list.push(row.key);
      variantsByAsset.set(row.asset_id, list);
    }
  }

  const s3Cfg =
    matchedAssets.some((asset) => asset.storage_backend === "s3") && rawS3Json
      ? safeJsonParse<StoredStorageConfig | null>(rawS3Json, null)
      : null;

  const keysByBackend = new Map<"r2" | "s3", string[]>();
  const refMediaKeys = new Set<string>();
  for (const asset of matchedAssets) {
    const list = keysByBackend.get(asset.storage_backend) ?? [];
    list.push(asset.key, ...(variantsByAsset.get(asset.id) ?? []));
    keysByBackend.set(asset.storage_backend, list);
    if (asset.key) {
      refMediaKeys.add(asset.key);
      refMediaKeys.add(`/blob/${encodeStorageKey(asset.key)}`);
    }
    if (asset.url) refMediaKeys.add(asset.url);
  }

  for (const [backend, keys] of keysByBackend) {
    await deleteStorageObjectsBatch(env, s3Cfg, keys, backend);
  }

  const deleteAssetStmts = chunkArray(matchedIds, 80).map((chunk) =>
    rawDb
      .prepare(`DELETE FROM media_assets WHERE id IN (${chunk.map(() => "?").join(", ")})`)
      .bind(...chunk),
  );
  const deleteRefStmts =
    refMediaKeys.size > 0
      ? chunkArray([...refMediaKeys], 80).map((chunk) =>
          rawDb
            .prepare(
              `DELETE FROM media_references WHERE media_key IN (${chunk.map(() => "?").join(", ")})`,
            )
            .bind(...chunk),
        )
      : [];

  try {
    await batchStatements(rawDb, [...deleteAssetStmts, ...deleteRefStmts], 50);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (deleteRefStmts.length > 0 && msg.includes("no such table: media_references")) {
      await batchStatements(rawDb, deleteAssetStmts, 50);
    } else {
      throw err;
    }
  }

  const freedBytes = matchedAssets.reduce((sum, item) => sum + item.size_bytes, 0);
  return {
    deletedCount: matchedAssets.length,
    deletedIds: matchedIds,
    freedBytes,
  };
}

export async function cleanupUnreferencedMediaAssets(
  rawDb: D1Database,
  env: RinEnv,
  assetIds: readonly number[],
): Promise<MediaBatchDeleteResult> {
  const uniqueIds = [...new Set(assetIds)].filter((id) => Number.isInteger(id) && id > 0);
  if (uniqueIds.length === 0) {
    return { deletedCount: 0, deletedIds: [], freedBytes: 0 };
  }

  const assetResults = await batchStatements(
    rawDb,
    chunkArray(uniqueIds, 80).map((chunk) =>
      rawDb
        .prepare(
          `SELECT id, key, url, size_bytes, storage_backend FROM media_assets WHERE id IN (${chunk.map(() => "?").join(", ")})`,
        )
        .bind(...chunk),
    ),
    50,
  );
  const assets: MediaAssetDeleteCandidate[] = [];
  for (const res of assetResults) {
    for (const row of (res.results ?? []) as MediaAssetDeleteCandidate[]) {
      assets.push(row);
    }
  }
  if (assets.length === 0) {
    return { deletedCount: 0, deletedIds: [], freedBytes: 0 };
  }

  const allKeys = new Set<string>();
  const keysByAssetId = new Map<number, string[]>();
  for (const asset of assets) {
    const candidateKeys = new Set<string>();
    if (asset.key) {
      candidateKeys.add(asset.key);
      candidateKeys.add(`/blob/${encodeStorageKey(asset.key)}`);
    }
    if (asset.url) {
      candidateKeys.add(asset.url);
    }
    keysByAssetId.set(asset.id, [...candidateKeys]);
    for (const k of candidateKeys) allKeys.add(k);
  }

  const referencedKeys = new Set<string>();
  if (allKeys.size > 0) {
    const indexedKindsSql = INDEXED_ONLY_REF_KINDS.map((k) => `'${k}'`).join(", ");
    const refStmts = chunkArray([...allKeys], 80).map((chunk) =>
      rawDb
        .prepare(
          `SELECT DISTINCT media_key FROM media_references WHERE media_key IN (${chunk.map(() => "?").join(", ")}) AND ref_kind IN (${indexedKindsSql})`,
        )
        .bind(...chunk),
    );
    const { usersStmt, settingsStmt, friendsStmt } = buildLiveRefStatements(rawDb);
    let results: D1Result<unknown>[];
    let friendsRes: D1Result<unknown> | undefined;
    try {
      results = await batchStatements(
        rawDb,
        [...refStmts, usersStmt, settingsStmt, friendsStmt],
        50,
      );
      friendsRes = results.pop();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("no such table: friends")) {
        try {
          results = await batchStatements(rawDb, [...refStmts, usersStmt, settingsStmt], 50);
        } catch (fallbackErr) {
          if (isMissingTableError(fallbackErr)) {
            return { deletedCount: 0, deletedIds: [], freedBytes: 0 };
          }
          throw fallbackErr;
        }
      } else if (isMissingTableError(err)) {
        return { deletedCount: 0, deletedIds: [], freedBytes: 0 };
      } else {
        throw err;
      }
    }
    const settingsRes = results.pop();
    const usersRes = results.pop();
    for (const res of results) {
      for (const row of (res.results ?? []) as Array<{ media_key: string }>) {
        referencedKeys.add(row.media_key);
      }
    }
    for (const liveRef of extractLiveRefsFromBatchResults(usersRes, settingsRes, friendsRes)) {
      referencedKeys.add(liveRef.mediaKey);
    }
  }

  const unreferencedAssets = assets.filter(
    (asset) => !(keysByAssetId.get(asset.id) ?? []).some((k) => referencedKeys.has(k)),
  );
  if (unreferencedAssets.length === 0) {
    return { deletedCount: 0, deletedIds: [], freedBytes: 0 };
  }

  return deleteMediaAssetsChunk(
    rawDb,
    env,
    unreferencedAssets.map((a) => a.id),
    { preloadedAssets: unreferencedAssets },
  );
}
