import { SETTING_KEYS } from "@openrin/core";
import { batchStatements, chunkArray } from "@openrin/db";
import type { RinEnv } from "@openrin/server";
import { deleteStorageObjectsBatch, encodeStorageKey } from "@openrin/server/storage";
import { parseS3Config } from "../server/storage-helpers.ts";
import { extractReferencedMediaKeys } from "./media-refs.ts";

export const MEDIA_BATCH_DELETE_TASK = "media:batch-delete";
export const MEDIA_BATCH_DELETE_CHUNK = 40;

export interface MediaBatchDeleteResult {
  deletedCount: number;
  deletedIds: number[];
  freedBytes: number;
}

export async function deleteMediaAssetsChunk(
  rawDb: D1Database,
  env: RinEnv,
  assetIds: readonly number[],
  options?: { uploaderId?: number },
): Promise<MediaBatchDeleteResult> {
  const uniqueIds = [...new Set(assetIds)].filter((id) => Number.isInteger(id) && id > 0);
  if (uniqueIds.length === 0) {
    return { deletedCount: 0, deletedIds: [], freedBytes: 0 };
  }

  const uploaderId = options?.uploaderId;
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
  const s3Stmt = rawDb
    .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
    .bind(SETTING_KEYS.STORAGE_S3);

  const lookupResults = await batchStatements(rawDb, [...assetStmts, s3Stmt], 50);
  const matchedAssets: Array<{
    id: number;
    key: string;
    url: string;
    size_bytes: number;
    storage_backend: "r2" | "s3";
  }> = [];
  for (let i = 0; i < assetStmts.length; i++) {
    for (const row of (lookupResults[i]?.results ?? []) as typeof matchedAssets) {
      matchedAssets.push(row);
    }
  }

  if (matchedAssets.length === 0) {
    return { deletedCount: 0, deletedIds: [], freedBytes: 0 };
  }

  const matchedIds = matchedAssets.map((asset) => asset.id);
  const variantsByAsset = new Map<number, string[]>();
  try {
    const variantResults = await batchStatements(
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
    for (const res of variantResults) {
      for (const row of (res?.results ?? []) as Array<{ asset_id: number; key: string }>) {
        const list = variantsByAsset.get(row.asset_id) ?? [];
        list.push(row.key);
        variantsByAsset.set(row.asset_id, list);
      }
    }
  } catch {
    // media_variants table may not exist on legacy databases
  }

  const s3Cfg = matchedAssets.some((asset) => asset.storage_backend === "s3")
    ? parseS3Config(
        (
          lookupResults[lookupResults.length - 1]?.results?.[0] as
            | { value_json?: string }
            | undefined
        )?.value_json,
      )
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

  await batchStatements(
    rawDb,
    chunkArray(matchedIds, 80).map((chunk) =>
      rawDb
        .prepare(`DELETE FROM media_assets WHERE id IN (${chunk.map(() => "?").join(", ")})`)
        .bind(...chunk),
    ),
    50,
  );

  if (refMediaKeys.size > 0) {
    await batchStatements(
      rawDb,
      chunkArray([...refMediaKeys], 80).map((chunk) =>
        rawDb
          .prepare(
            `DELETE FROM media_references WHERE media_key IN (${chunk.map(() => "?").join(", ")})`,
          )
          .bind(...chunk),
      ),
      50,
    ).catch(() => {});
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

  const assets: Array<{ id: number; key: string; url: string }> = [];
  for (const chunk of chunkArray(uniqueIds, 80)) {
    const placeholders = chunk.map(() => "?").join(", ");
    const res = await rawDb
      .prepare(`SELECT id, key, url FROM media_assets WHERE id IN (${placeholders})`)
      .bind(...chunk)
      .all<{ id: number; key: string; url: string }>();
    for (const row of res.results ?? []) {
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
    try {
      for (const chunk of chunkArray([...allKeys], 80)) {
        const placeholders = chunk.map(() => "?").join(", ");
        const res = await rawDb
          .prepare(
            `SELECT DISTINCT media_key FROM media_references WHERE media_key IN (${placeholders})`,
          )
          .bind(...chunk)
          .all<{ media_key: string }>();
        for (const row of res.results ?? []) {
          referencedKeys.add(row.media_key);
        }
      }
    } catch {
      return { deletedCount: 0, deletedIds: [], freedBytes: 0 };
    }
  }

  if (allKeys.size > 0) {
    try {
      const friendsRes = await rawDb
        .prepare("SELECT avatar_url FROM friends WHERE avatar_url != ''")
        .all<{ avatar_url: string }>();
      for (const row of friendsRes.results ?? []) {
        if (!row.avatar_url) continue;
        for (const key of extractReferencedMediaKeys([row.avatar_url])) {
          referencedKeys.add(key);
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!msg.includes("no such table: friends")) {
        return { deletedCount: 0, deletedIds: [], freedBytes: 0 };
      }
    }
  }

  const unreferencedIds = assets
    .filter((asset) => !(keysByAssetId.get(asset.id) ?? []).some((k) => referencedKeys.has(k)))
    .map((asset) => asset.id);
  if (unreferencedIds.length === 0) {
    return { deletedCount: 0, deletedIds: [], freedBytes: 0 };
  }

  return deleteMediaAssetsChunk(rawDb, env, unreferencedIds);
}
