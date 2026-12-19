import { chunkArray } from "@openrin/db";
import type { PluginRuntimeContext } from "@openrin/plugin-kernel/server";
import type { RinEnv } from "@openrin/server";
import { resolveImagesBinding, resolveTaskQueue } from "@openrin/server/bindings";
import { sniffImageMimeFromBytes } from "@openrin/server/image-mime";
import { enqueueTaskBatch } from "@openrin/server/task-queue";
import {
  RECOMPRESS_AVATARS_QUEUE_CHUNK,
  RECOMPRESS_AVATARS_QUEUE_TASK,
  RECOMPRESS_AVATARS_QUEUE_THRESHOLD,
  type RecompressFriendAvatarItemResult,
  type RecompressFriendAvatarsResponse,
} from "../lib/avatar-compress-contracts.ts";
import { compressAvatarBytesWithImages, isNonCompressibleAvatarMime } from "./avatar-compress.ts";
import {
  applyFriendAvatarUpdates,
  type FriendAvatarOpRuntime,
  queryInChunks,
  resolveStoreContext,
  runConcurrentPool,
  storeFriendAvatarImage,
} from "./friends-avatar-ops.ts";
import {
  type FriendAvatarRow,
  fetchStoredAvatarBytes,
  findRecompressCandidates,
  type MediaAssetAvatarRow,
} from "./friends-recompress-candidates.ts";

const RECOMPRESS_CONCURRENCY = 4;

export type RecompressFriendAvatarsRuntime = FriendAvatarOpRuntime;

interface UpdatedAvatarEntry {
  friend: FriendAvatarRow;
  oldAsset: MediaAssetAvatarRow;
  result: RecompressFriendAvatarItemResult;
  newAvatarUrl?: string;
}

async function applyUpdatesAndCleanup(
  rawDb: D1Database,
  env: RinEnv,
  updates: readonly UpdatedAvatarEntry[],
  emit?: PluginRuntimeContext["emit"],
): Promise<number> {
  if (updates.length === 0) return 0;
  const cacheEpoch = await applyFriendAvatarUpdates(
    rawDb,
    updates.map((entry) => ({
      id: entry.friend.id,
      name: entry.friend.name,
      avatarUrl: entry.newAvatarUrl!,
    })),
    emit,
  );
  if (!emit) return cacheEpoch;

  const oldUrls = [...new Set(updates.map((entry) => entry.oldAsset.url))];
  const usedRows = await queryInChunks<{ avatar_url?: string }>(
    rawDb,
    "SELECT DISTINCT avatar_url FROM friends WHERE avatar_url != '' AND avatar_url IN",
    oldUrls,
  );
  const stillUsedUrls = new Set(usedRows.map((row) => row.avatar_url).filter(Boolean));
  const cleanupIds = [
    ...new Set(
      updates
        .filter((entry) => !stillUsedUrls.has(entry.oldAsset.url))
        .map((entry) => entry.oldAsset.id),
    ),
  ];
  if (cleanupIds.length > 0) {
    await emit.bail(
      "media:cleanup-unreferenced" as never,
      { db: rawDb, env, assetIds: cleanupIds } as never,
    );
  }
  return cacheEpoch;
}

export async function recompressFriendAvatarsByIds(
  runtime: RecompressFriendAvatarsRuntime,
  options?: {
    ids?: readonly number[];
    force?: boolean;
    allowQueue?: boolean;
    emit?: PluginRuntimeContext["emit"];
  },
): Promise<RecompressFriendAvatarsResponse> {
  const db = runtime.db;
  const rawDb = runtime.rawDb ?? db;
  const selfOrigin = runtime.selfOrigin ?? "";
  const force = options?.force === true;
  const { candidates, s3Cfg } = await findRecompressCandidates(
    rawDb,
    db,
    selfOrigin,
    options?.ids,
    force,
  );

  if (!resolveImagesBinding(runtime.env)) {
    return {
      ok: true,
      mode: "browser",
      targets: candidates.map(({ friend, asset }) => ({
        friendId: friend.id,
        avatarUrl: friend.avatar_url,
        sizeBytes: asset.size_bytes,
      })),
    };
  }

  const emptySync = (
    mode: "sync" | "queue",
    queuedCount?: number,
  ): RecompressFriendAvatarsResponse => ({
    ok: true,
    mode,
    ...(queuedCount !== undefined ? { queuedCount } : {}),
    compressedCount: 0,
    skippedCount: 0,
    failedCount: 0,
    savedBytes: 0,
    items: [],
    cacheEpoch: 0,
  });

  if (candidates.length === 0) return emptySync("sync");

  if (
    options?.allowQueue &&
    candidates.length > RECOMPRESS_AVATARS_QUEUE_THRESHOLD &&
    resolveTaskQueue(runtime.env)
  ) {
    const candidateIds = candidates.map((c) => c.friend.id);
    const tasks = chunkArray(candidateIds, RECOMPRESS_AVATARS_QUEUE_CHUNK).map((chunk) => ({
      type: RECOMPRESS_AVATARS_QUEUE_TASK,
      data: { ids: chunk, force, selfOrigin, uploaderId: runtime.uploaderId ?? null },
    }));
    await enqueueTaskBatch(runtime.env, tasks);
    return emptySync("queue", candidateIds.length);
  }

  const storeContext = resolveStoreContext(runtime);
  const ordered: UpdatedAvatarEntry[] = new Array(candidates.length);
  await runConcurrentPool(candidates.length, RECOMPRESS_CONCURRENCY, async (idx) => {
    const { friend, asset } = candidates[idx]!;
    try {
      const origBytes = await fetchStoredAvatarBytes(runtime.env, s3Cfg, asset.key);
      if (!origBytes || origBytes.byteLength === 0) {
        ordered[idx] = {
          friend,
          oldAsset: asset,
          result: { id: friend.id, status: "skipped", reason: "Source bytes unavailable" },
        };
        return;
      }
      const effectiveMime = sniffImageMimeFromBytes(origBytes)?.mimeType ?? asset.mime_type;
      if (isNonCompressibleAvatarMime(effectiveMime)) {
        ordered[idx] = { friend, oldAsset: asset, result: { id: friend.id, status: "skipped" } };
        return;
      }
      const compressed = await compressAvatarBytesWithImages(runtime.env, origBytes, effectiveMime);
      if (!compressed.compressed) {
        ordered[idx] = { friend, oldAsset: asset, result: { id: friend.id, status: "skipped" } };
        return;
      }
      const file = new File([compressed.bytes.slice()], `friend-${friend.id}.webp`, {
        type: "image/webp",
      });
      const newAsset = await storeFriendAvatarImage(
        options?.emit,
        storeContext,
        file,
        runtime.uploaderId,
        s3Cfg,
        {
          verifyMagicBytes: true,
          width: compressed.width,
          height: compressed.height,
          skipAutoCompress: true,
        },
      );
      const savedBytes = Math.max(0, origBytes.byteLength - compressed.bytes.byteLength);
      ordered[idx] = {
        friend,
        oldAsset: asset,
        newAvatarUrl: newAsset.url,
        result: { id: friend.id, status: "compressed", avatarUrl: newAsset.url, savedBytes },
      };
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      ordered[idx] = {
        friend,
        oldAsset: asset,
        result: { id: friend.id, status: "failed", reason: reason.slice(0, 120) },
      };
    }
  });

  const cacheEpoch = await applyUpdatesAndCleanup(
    rawDb,
    runtime.env,
    ordered.filter((entry) => Boolean(entry.newAvatarUrl)),
    options?.emit,
  );

  let compressedCount = 0;
  let skippedCount = 0;
  let failedCount = 0;
  let savedBytes = 0;
  const items = ordered.map((entry) => {
    if (entry.result.status === "compressed") {
      compressedCount += 1;
      savedBytes += entry.result.savedBytes ?? 0;
    } else if (entry.result.status === "skipped") skippedCount += 1;
    else failedCount += 1;
    return entry.result;
  });

  return {
    ok: true,
    mode: "sync",
    compressedCount,
    skippedCount,
    failedCount,
    savedBytes,
    items,
    cacheEpoch,
  };
}
