import { SETTING_KEYS } from "@openrin/core";
import { batchStatements, chunkArray } from "@openrin/db";
import type { RinEnv } from "@openrin/server";
import { resolveR2Bucket } from "@openrin/server/bindings";
import { DEFAULT_STORAGE_S3, type StoredStorageConfig } from "@openrin/server/settings-store";
import { fetchS3Object } from "@openrin/server/storage";
import { safeJsonParse } from "@openrin/server/utils";
import {
  FRIEND_AVATAR_MAX_DIM,
  FRIEND_AVATAR_RECOMPRESS_SIZE_THRESHOLD,
} from "../lib/avatar-compress-contracts.ts";
import { isNonCompressibleAvatarMime, isNonCompressibleAvatarUrl } from "./avatar-compress.ts";
import { isAlreadyLocalAvatarUrl } from "./friends-avatars.ts";

export interface FriendAvatarRow {
  id: number;
  name: string;
  avatar_url: string;
}

export interface MediaAssetAvatarRow {
  id: number;
  key: string;
  url: string;
  mime_type: string;
  size_bytes: number;
  width: number | null;
  height: number | null;
}

export interface RecompressCandidate {
  friend: FriendAvatarRow;
  asset: MediaAssetAvatarRow;
}

function isOversizedAsset(asset: MediaAssetAvatarRow): boolean {
  return (
    asset.width === null ||
    asset.height === null ||
    asset.width > FRIEND_AVATAR_MAX_DIM ||
    asset.height > FRIEND_AVATAR_MAX_DIM ||
    asset.size_bytes > FRIEND_AVATAR_RECOMPRESS_SIZE_THRESHOLD
  );
}

export async function fetchStoredAvatarBytes(
  env: RinEnv,
  s3Cfg: StoredStorageConfig,
  key: string,
): Promise<Uint8Array | null> {
  const r2 = resolveR2Bucket(env);
  if (r2) {
    const obj = await r2.bucket.get(key);
    return obj ? new Uint8Array(await obj.arrayBuffer()) : null;
  }
  if (s3Cfg.s3Endpoint && s3Cfg.s3Bucket && s3Cfg.s3AccessKeyId && s3Cfg.s3SecretAccessKey) {
    const res = await fetchS3Object(s3Cfg, key, "GET");
    return res ? new Uint8Array(await res.arrayBuffer()) : null;
  }
  return null;
}

export async function findRecompressCandidates(
  rawDb: D1Database,
  db: D1Database,
  selfOrigin: string,
  ids: readonly number[] | undefined,
  force: boolean,
): Promise<{ candidates: RecompressCandidate[]; s3Cfg: StoredStorageConfig }> {
  const uniqueIds = ids ? [...new Set(ids)] : [];
  const settingStmt = db
    .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
    .bind(SETTING_KEYS.STORAGE_S3);

  interface JoinedRow extends FriendAvatarRow {
    asset_id: number;
    asset_key: string;
    asset_url: string;
    mime_type: string;
    size_bytes: number;
    width: number | null;
    height: number | null;
  }

  const friendJoinStmts =
    uniqueIds.length > 0
      ? chunkArray(uniqueIds, 80).map((chunk) =>
          rawDb
            .prepare(
              "SELECT f.id, f.name, f.avatar_url, a.id AS asset_id, a.key AS asset_key, a.url AS asset_url, a.mime_type, a.size_bytes, a.width, a.height " +
                "FROM friends f INNER JOIN media_assets a ON a.url = f.avatar_url " +
                `WHERE f.avatar_url != '' AND f.id IN (${chunk.map(() => "?").join(", ")})`,
            )
            .bind(...chunk),
        )
      : [
          rawDb.prepare(
            "SELECT f.id, f.name, f.avatar_url, a.id AS asset_id, a.key AS asset_key, a.url AS asset_url, a.mime_type, a.size_bytes, a.width, a.height " +
              "FROM friends f INNER JOIN media_assets a ON a.url = f.avatar_url " +
              "WHERE f.avatar_url != ''",
          ),
        ];

  let s3Cfg = DEFAULT_STORAGE_S3;
  let joinedRows: JoinedRow[] = [];
  try {
    const batchRes = await batchStatements(rawDb, [settingStmt, ...friendJoinStmts], 50);
    const rawS3 = (batchRes[0]?.results?.[0] as { value_json?: string } | undefined)?.value_json;
    s3Cfg = safeJsonParse<StoredStorageConfig>(rawS3, DEFAULT_STORAGE_S3);
    joinedRows = batchRes.slice(1).flatMap((res) => (res?.results ?? []) as JoinedRow[]);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!/no such table.*media_assets/i.test(msg)) throw err;
    return { candidates: [], s3Cfg };
  }

  const candidates: RecompressCandidate[] = [];
  for (const row of joinedRows) {
    if (
      !row.avatar_url ||
      !isAlreadyLocalAvatarUrl(row.avatar_url, selfOrigin, s3Cfg.s3AccessHost ?? "") ||
      isNonCompressibleAvatarUrl(row.avatar_url)
    ) {
      continue;
    }
    const asset: MediaAssetAvatarRow = {
      id: row.asset_id,
      key: row.asset_key,
      url: row.asset_url,
      mime_type: row.mime_type,
      size_bytes: row.size_bytes,
      width: row.width,
      height: row.height,
    };
    if (isNonCompressibleAvatarMime(asset.mime_type)) continue;
    if (!force && !isOversizedAsset(asset)) continue;
    candidates.push({
      friend: { id: row.id, name: row.name, avatar_url: row.avatar_url },
      asset,
    });
  }
  return { candidates, s3Cfg };
}
