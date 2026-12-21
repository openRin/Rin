import type { MediaAssetDTO } from "@openrin/contracts";
import type { RouterContext } from "@openrin/contracts/router";
import { parseCacheEpochFromBatchResult, prepareCacheEpochBumpStatement } from "@openrin/core";
import { batchStatements, chunkArray } from "@openrin/db";
import type { PluginRuntimeContext } from "@openrin/plugin-kernel/server";
import type { RinEnv, ServerEnv } from "@openrin/server";
import { AppError } from "@openrin/server/errors";
import type { StoredStorageConfig } from "@openrin/server/settings-store";

export const MAX_FRIEND_AVATAR_BYTES = 2 * 1024 * 1024;

export interface FriendAvatarOpRuntime {
  db: D1Database;
  rawDb?: D1Database;
  env: RinEnv;
  selfOrigin?: string;
  uploaderId?: number | null;
  context?: RouterContext<ServerEnv>;
}

export async function queryInChunks<T>(
  rawDb: D1Database,
  sqlPrefix: string,
  values: readonly (string | number)[],
  chunkSize = 80,
  batchSize = 50,
): Promise<T[]> {
  if (values.length === 0) return [];
  const stmts = chunkArray(values, chunkSize).map((chunk) =>
    rawDb.prepare(`${sqlPrefix} (${chunk.map(() => "?").join(", ")})`).bind(...chunk),
  );
  const results = await batchStatements(rawDb, stmts, batchSize);
  const rows: T[] = [];
  for (const res of results) {
    for (const row of (res?.results ?? []) as T[]) {
      rows.push(row);
    }
  }
  return rows;
}

export async function runConcurrentPool(
  total: number,
  concurrency: number,
  worker: (index: number) => Promise<void>,
  shouldStop?: () => boolean,
): Promise<void> {
  let cursor = 0;
  const workerCount = Math.min(concurrency, total);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < total && !shouldStop?.()) {
        const idx = cursor++;
        await worker(idx);
      }
    }),
  );
}

export function syncFriendAvatarRef(
  rawDb: D1Database,
  emit: PluginRuntimeContext["emit"] | undefined,
  id: number,
  name: string,
  avatarUrl?: string,
) {
  return emit?.parallel(
    "media:sync-references" as never,
    {
      db: rawDb,
      refKind: "friend",
      refId: id,
      refLabel: name,
      texts: avatarUrl ? [avatarUrl] : [],
    } as never,
  );
}

export function isLocalAvatarCandidate(avatarUrl: string): boolean {
  const trimmed = avatarUrl.trim();
  return trimmed.startsWith("/blob/") || trimmed.includes("/blob/") || trimmed.includes("uploads/");
}

export async function deleteFriendMediaRefsBatch(
  rawDb: D1Database,
  ids: readonly number[],
): Promise<void> {
  if (ids.length === 0) return;
  try {
    const stmts = chunkArray(ids, 80).map((chunk) =>
      rawDb
        .prepare(
          `DELETE FROM media_references WHERE ref_kind = 'friend' AND ref_id IN (${chunk.map(() => "?").join(", ")})`,
        )
        .bind(...chunk),
    );
    await batchStatements(rawDb, stmts, 50);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!msg.includes("no such table")) throw err;
  }
}

export async function applyFriendAvatarUpdates(
  rawDb: D1Database,
  updates: ReadonlyArray<{ id: number; name: string; avatarUrl: string }>,
  emit?: PluginRuntimeContext["emit"],
): Promise<number> {
  if (updates.length === 0) return 0;
  const nowIso = new Date().toISOString();
  const ids = updates.map((item) => item.id);
  const stmts: D1PreparedStatement[] = updates.map((item) =>
    rawDb
      .prepare("UPDATE friends SET avatar_url = ?, updated_at = ? WHERE id = ?")
      .bind(item.avatarUrl, nowIso, item.id),
  );
  const approvedStmts = chunkArray(ids, 80).map((chunk) =>
    rawDb
      .prepare(
        `SELECT id FROM friends WHERE id IN (${chunk.map(() => "?").join(", ")}) AND status = 'approved' LIMIT 1`,
      )
      .bind(...chunk),
  );
  const batchRes = await batchStatements(rawDb, [...approvedStmts, ...stmts]);
  const hasApproved = batchRes
    .slice(0, approvedStmts.length)
    .some((res) => (res?.results?.length ?? 0) > 0);
  let cacheEpoch = 0;
  if (hasApproved) {
    const epochRes = (await prepareCacheEpochBumpStatement(rawDb, nowIso).run()) as D1Result<{
      value_json?: string;
    }>;
    cacheEpoch = parseCacheEpochFromBatchResult(epochRes);
  }
  if (emit) {
    if (updates.length === 1) {
      const item = updates[0]!;
      await syncFriendAvatarRef(rawDb, emit, item.id, item.name, item.avatarUrl);
    } else {
      const refStmts: D1PreparedStatement[] = chunkArray(ids, 80).map((chunk) =>
        rawDb
          .prepare(
            `DELETE FROM media_references WHERE ref_kind = 'friend' AND ref_id IN (${chunk.map(() => "?").join(", ")})`,
          )
          .bind(...chunk),
      );
      const extractedList = await Promise.all(
        updates.map(
          (item) =>
            emit.bail(
              "media:extract-keys" as never,
              { texts: item.avatarUrl ? [item.avatarUrl] : [] } as never,
            ) as Promise<string[] | undefined>,
        ),
      );
      for (let i = 0; i < updates.length; i += 1) {
        const item = updates[i]!;
        const keys = extractedList[i] ?? [];
        for (const key of keys) {
          refStmts.push(
            rawDb
              .prepare(
                "INSERT OR IGNORE INTO media_references (media_key, ref_kind, ref_id, ref_label) VALUES (?, 'friend', ?, ?)",
              )
              .bind(key, item.id, item.name),
          );
        }
      }
      try {
        await batchStatements(rawDb, refStmts, 50);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!msg.includes("no such table")) throw err;
      }
    }
  }
  return cacheEpoch;
}

export function resolveStoreContext(runtime: FriendAvatarOpRuntime): RouterContext<ServerEnv> {
  const db = runtime.db;
  const rawDb = runtime.rawDb ?? db;
  return (
    runtime.context ??
    ({
      env: runtime.env,
      get: (key: string) => (key === "db" ? db : key === "rawDb" ? rawDb : undefined),
    } as unknown as RouterContext<ServerEnv>)
  );
}

export async function storeFriendAvatarImage(
  emit: PluginRuntimeContext["emit"] | undefined,
  context: RouterContext<ServerEnv>,
  file: File,
  uploaderId: number | null | undefined,
  s3Cfg: StoredStorageConfig,
  options: Record<string, unknown>,
): Promise<MediaAssetDTO> {
  const asset = (await emit?.bail(
    "media:store-image" as never,
    {
      context,
      file,
      uploaderId: uploaderId ?? null,
      options: {
        preloadedS3Cfg: s3Cfg,
        maxBytes: MAX_FRIEND_AVATAR_BYTES,
        ...options,
      },
    } as never,
  )) as MediaAssetDTO | undefined;
  if (!asset) {
    throw new AppError("MODULE_DISABLED", 403, "common.moduleDisabled", {
      params: { featureId: "media" },
    });
  }
  return asset;
}
