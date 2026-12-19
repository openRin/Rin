import type { MediaAssetDTO } from "@openrin/contracts";
import type { RouterContext } from "@openrin/contracts/router";
import { parseCacheEpochFromBatchResult, prepareCacheEpochBumpStatement } from "@openrin/core";
import { batchStatements, chunkArray } from "@openrin/db";
import type { PluginRuntimeContext } from "@openrin/plugin-kernel/server";
import type { RinEnv, ServerEnv } from "@openrin/server";
import { resolveImagesBinding, resolveTaskQueue } from "@openrin/server/bindings";
import { AppError } from "@openrin/server/errors";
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
  type FriendAvatarRow,
  fetchStoredAvatarBytes,
  findRecompressCandidates,
  type MediaAssetAvatarRow,
} from "./friends-recompress-candidates.ts";

const RECOMPRESS_CONCURRENCY = 4;
const MAX_AVATAR_STORE_BYTES = 2 * 1024 * 1024;

export interface RecompressFriendAvatarsRuntime {
  db: D1Database;
  rawDb?: D1Database;
  env: RinEnv;
  selfOrigin?: string;
  uploaderId?: number | null;
  context?: RouterContext<ServerEnv>;
}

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
  const nowIso = new Date().toISOString();
  const stmts = updates.map((entry) =>
    rawDb
      .prepare("UPDATE friends SET avatar_url = ?, updated_at = ? WHERE id = ?")
      .bind(entry.newAvatarUrl, nowIso, entry.friend.id),
  );
  const epochStmt = prepareCacheEpochBumpStatement(rawDb, nowIso);
  const batchRes = await batchStatements(rawDb, [...stmts, epochStmt]);
  const cacheEpoch = parseCacheEpochFromBatchResult(
    batchRes[batchRes.length - 1] as D1Result<{ value_json?: string }> | undefined,
  );

  if (!emit) return cacheEpoch;

  await Promise.all(
    updates.map((entry) =>
      emit.parallel(
        "media:sync-references" as never,
        {
          db: rawDb,
          refKind: "friend",
          refId: entry.friend.id,
          refLabel: entry.friend.name,
          texts: [entry.newAvatarUrl!],
        } as never,
      ),
    ),
  );

  const oldUrls = [...new Set(updates.map((entry) => entry.oldAsset.url))];
  const stillUsedUrls = new Set<string>();
  const checkRes = await batchStatements(
    rawDb,
    chunkArray(oldUrls, 80).map((chunk) =>
      rawDb
        .prepare(
          `SELECT DISTINCT avatar_url FROM friends WHERE avatar_url IN (${chunk.map(() => "?").join(", ")})`,
        )
        .bind(...chunk),
    ),
    50,
  );
  for (const res of checkRes) {
    for (const row of (res?.results ?? []) as Array<{ avatar_url?: string }>) {
      if (row.avatar_url) stillUsedUrls.add(row.avatar_url);
    }
  }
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
  const rawDb = runtime.rawDb ?? runtime.db;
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

  if (candidates.length === 0) {
    return {
      ok: true,
      mode: "sync",
      compressedCount: 0,
      skippedCount: 0,
      failedCount: 0,
      savedBytes: 0,
      items: [],
      cacheEpoch: 0,
    };
  }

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
    return {
      ok: true,
      mode: "queue",
      queuedCount: candidateIds.length,
      compressedCount: 0,
      skippedCount: 0,
      failedCount: 0,
      savedBytes: 0,
      items: [],
      cacheEpoch: 0,
    };
  }

  const storeContext =
    runtime.context ??
    ({
      env: runtime.env,
      get: (key: string) => (key === "db" ? db : key === "rawDb" ? rawDb : undefined),
    } as unknown as RouterContext<ServerEnv>);

  const ordered: UpdatedAvatarEntry[] = new Array(candidates.length);
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(RECOMPRESS_CONCURRENCY, candidates.length) }, async () => {
      while (cursor < candidates.length) {
        const idx = cursor++;
        const { friend, asset } = candidates[idx]!;
        try {
          const origBytes = await fetchStoredAvatarBytes(runtime.env, s3Cfg, asset.key);
          if (!origBytes || origBytes.byteLength === 0) {
            ordered[idx] = {
              friend,
              oldAsset: asset,
              result: { id: friend.id, status: "skipped", reason: "Source bytes unavailable" },
            };
            continue;
          }
          const sniffed = sniffImageMimeFromBytes(origBytes);
          const effectiveMime = sniffed?.mimeType ?? asset.mime_type;
          if (isNonCompressibleAvatarMime(effectiveMime)) {
            ordered[idx] = {
              friend,
              oldAsset: asset,
              result: { id: friend.id, status: "skipped" },
            };
            continue;
          }
          const compressed = await compressAvatarBytesWithImages(
            runtime.env,
            origBytes,
            effectiveMime,
          );
          if (!compressed.compressed) {
            ordered[idx] = {
              friend,
              oldAsset: asset,
              result: { id: friend.id, status: "skipped" },
            };
            continue;
          }
          const file = new File([compressed.bytes.slice()], `friend-${friend.id}.webp`, {
            type: "image/webp",
          });
          const newAsset = (await options?.emit?.bail(
            "media:store-image" as never,
            {
              context: storeContext,
              file,
              uploaderId: runtime.uploaderId ?? null,
              options: {
                preloadedS3Cfg: s3Cfg,
                maxBytes: MAX_AVATAR_STORE_BYTES,
                verifyMagicBytes: true,
                width: compressed.width,
                height: compressed.height,
                skipAutoCompress: true,
              },
            } as never,
          )) as MediaAssetDTO | undefined;
          if (!newAsset) {
            throw new AppError("MODULE_DISABLED", 403, "common.moduleDisabled", {
              params: { featureId: "media" },
            });
          }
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
      }
    }),
  );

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
    } else if (entry.result.status === "skipped") {
      skippedCount += 1;
    } else {
      failedCount += 1;
    }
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
