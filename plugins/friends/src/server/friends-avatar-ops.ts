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

export async function applyFriendAvatarUpdates(
  rawDb: D1Database,
  updates: ReadonlyArray<{ id: number; name: string; avatarUrl: string }>,
  emit?: PluginRuntimeContext["emit"],
): Promise<number> {
  if (updates.length === 0) return 0;
  const nowIso = new Date().toISOString();
  const stmts = updates.map((item) =>
    rawDb
      .prepare("UPDATE friends SET avatar_url = ?, updated_at = ? WHERE id = ?")
      .bind(item.avatarUrl, nowIso, item.id),
  );
  const epochStmt = prepareCacheEpochBumpStatement(rawDb, nowIso);
  const batchRes = await batchStatements(rawDb, [...stmts, epochStmt]);
  const cacheEpoch = parseCacheEpochFromBatchResult(
    batchRes[batchRes.length - 1] as D1Result<{ value_json?: string }> | undefined,
  );
  if (emit) {
    await Promise.all(
      updates.map((item) => syncFriendAvatarRef(rawDb, emit, item.id, item.name, item.avatarUrl)),
    );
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
