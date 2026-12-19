import { readSetting, SETTING_KEYS } from "@openrin/core";
import type { RinEnv } from "@openrin/server";
import { resolveR2Bucket } from "@openrin/server/bindings";
import { DEFAULT_STORAGE_S3, type StoredStorageConfig } from "@openrin/server/settings-store";
import { fetchS3Object } from "@openrin/server/storage";
import {
  FRIEND_AVATAR_MAX_DIM,
  FRIEND_AVATAR_RECOMPRESS_SIZE_THRESHOLD,
} from "../lib/avatar-compress-contracts.ts";
import { isNonCompressibleAvatarMime, isNonCompressibleAvatarUrl } from "./avatar-compress.ts";
import { queryInChunks } from "./friends-avatar-ops.ts";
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
  const [friendRows, s3Cfg] = await Promise.all([
    uniqueIds.length > 0
      ? queryInChunks<FriendAvatarRow>(
          rawDb,
          "SELECT id, name, avatar_url FROM friends WHERE id IN",
          uniqueIds,
        )
      : rawDb
          .prepare("SELECT id, name, avatar_url FROM friends")
          .all<FriendAvatarRow>()
          .then((res) => res.results ?? []),
    readSetting<StoredStorageConfig>(db, SETTING_KEYS.STORAGE_S3, DEFAULT_STORAGE_S3),
  ]);

  const localFriends = friendRows.filter(
    (row) =>
      row.avatar_url &&
      isAlreadyLocalAvatarUrl(row.avatar_url, selfOrigin, s3Cfg.s3AccessHost ?? "") &&
      !isNonCompressibleAvatarUrl(row.avatar_url),
  );
  if (localFriends.length === 0) return { candidates: [], s3Cfg };

  const uniqueUrls = [...new Set(localFriends.map((f) => f.avatar_url))];
  let assetRows: MediaAssetAvatarRow[];
  try {
    assetRows = await queryInChunks<MediaAssetAvatarRow>(
      rawDb,
      "SELECT id, key, url, mime_type, size_bytes, width, height FROM media_assets WHERE url IN",
      uniqueUrls,
    );
  } catch {
    return { candidates: [], s3Cfg };
  }
  const assetByUrl = new Map(assetRows.map((row) => [row.url, row]));

  const candidates: RecompressCandidate[] = [];
  for (const friend of localFriends) {
    const asset = assetByUrl.get(friend.avatar_url);
    if (!asset) continue;
    if (isNonCompressibleAvatarMime(asset.mime_type)) continue;
    if (!force && !isOversizedAsset(asset)) continue;
    candidates.push({ friend, asset });
  }
  return { candidates, s3Cfg };
}
