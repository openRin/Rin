import * as v from "@openrin/contracts/validate";

export const FRIEND_AVATAR_MAX_DIM = 128;
export const FRIEND_AVATAR_QUALITY = 82;
export const FRIEND_AVATAR_RECOMPRESS_SIZE_THRESHOLD = 32 * 1024;

export const RECOMPRESS_AVATARS_QUEUE_TASK = "friends:recompress-avatars";
export const RECOMPRESS_AVATARS_QUEUE_THRESHOLD = 15;
export const RECOMPRESS_AVATARS_QUEUE_CHUNK = 10;

export const RecompressFriendAvatarsSchema = v.object({
  ids: v.optional(
    v.pipe(v.array(v.pipe(v.number(), v.integer(), v.minValue(1))), v.maxLength(200)),
  ),
  force: v.optional(v.boolean(), false),
});

export type RecompressFriendAvatarsInput = v.InferInput<typeof RecompressFriendAvatarsSchema>;

export interface RecompressFriendAvatarItemResult {
  id: number;
  status: "compressed" | "skipped" | "failed";
  avatarUrl?: string;
  savedBytes?: number;
  reason?: string;
}

export interface RecompressFriendAvatarTarget {
  friendId: number;
  avatarUrl: string;
  sizeBytes: number;
}

export interface RecompressFriendAvatarsResponse {
  ok: boolean;
  mode: "sync" | "queue" | "browser";
  queuedCount?: number;
  compressedCount?: number;
  skippedCount?: number;
  failedCount?: number;
  savedBytes?: number;
  items?: RecompressFriendAvatarItemResult[];
  targets?: RecompressFriendAvatarTarget[];
  cacheEpoch?: number;
}
