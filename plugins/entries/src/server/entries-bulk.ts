import { type BatchEntriesResponse, BatchEntriesSchema } from "@openrin/blog-core/contracts";
import { isMissingPinnedAtColumnError } from "@openrin/blog-core/fast-reader";
import type { InferOutput } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import {
  hasPermission,
  parseCacheEpochFromBatchResult,
  prepareCacheEpochBumpStatement,
} from "@openrin/core";
import { chunkArray } from "@openrin/db";
import type { ServerEnv } from "@openrin/server";
import { resourceCacheScope, setCacheScope } from "@openrin/server/cache-scope";
import { validateJson } from "@openrin/server/errors";
import { assertCanManageEntries } from "./entries-stale-renders.ts";

async function resolveTargetEntryIds(
  rawDb: D1Database,
  uniqueIds: number[],
  userId: number,
  isAny: boolean,
): Promise<number[]> {
  if (isAny) return uniqueIds;
  const stmts = chunkArray(uniqueIds, 80).map((chunk) => {
    const placeholders = chunk.map(() => "?").join(", ");
    return rawDb
      .prepare(`SELECT id FROM entries WHERE id IN (${placeholders}) AND author_id = ?`)
      .bind(...chunk, userId);
  });
  const results = await rawDb.batch(stmts);
  const ownedIds: number[] = [];
  for (const res of results) {
    for (const row of (res.results ?? []) as Array<{ id?: number }>) {
      if (typeof row.id === "number") ownedIds.push(row.id);
    }
  }
  return ownedIds;
}

function collectAffectedEntryIds(
  batchResults: D1Result[],
  startIndex: number,
  chunkCount: number,
): number[] {
  const affectedIds: number[] = [];
  for (let i = startIndex; i < startIndex + chunkCount; i++) {
    const rows = (batchResults[i]?.results ?? []) as Array<{ id?: number }>;
    for (const row of rows) {
      if (typeof row.id === "number") affectedIds.push(row.id);
    }
  }
  return affectedIds;
}

export function createEntryBulkRouter(): Router<ServerEnv> {
  const app = new Router<ServerEnv>();
  app.post("/", validateJson(BatchEntriesSchema, "entries.invalidBatchPayload"), async (c) => {
    const user = c.get("user")!;
    assertCanManageEntries(user.role);
    const isAny = hasPermission(user.role, "entries:manage:any");

    const rawDb = c.get("rawDb");
    const input = c.req.valid<InferOutput<typeof BatchEntriesSchema>>("json");
    const uniqueIds = [...new Set(input.ids)];
    const nowIso = new Date().toISOString();

    const targetIds =
      input.action === "pin" || input.action === "unpin"
        ? uniqueIds
        : await resolveTargetEntryIds(rawDb, uniqueIds, user.id, isAny);

    if (targetIds.length === 0) {
      setCacheScope(c, "none");
      return c.json({
        ok: true,
        action: input.action,
        affectedCount: 0,
        affectedIds: [],
        cacheEpoch: 0,
      } satisfies BatchEntriesResponse);
    }

    const chunks = chunkArray(targetIds, 80);
    const epochStmt = prepareCacheEpochBumpStatement(rawDb, nowIso);
    const ownerClause = isAny ? "" : " AND author_id = ?";
    const buildUpdateStmts = (includePinnedAt: boolean) =>
      chunks.map((chunk) => {
        const ph = chunk.map(() => "?").join(", ");
        switch (input.action) {
          case "delete":
            return rawDb
              .prepare(`DELETE FROM entries WHERE id IN (${ph}) RETURNING id`)
              .bind(...chunk);
          case "unpublish":
            return rawDb
              .prepare(
                `UPDATE entries SET status = 'draft', updated_at = ? WHERE id IN (${ph}) RETURNING id`,
              )
              .bind(nowIso, ...chunk);
          case "publish":
            return rawDb
              .prepare(
                `UPDATE entries SET status = 'published', published_at = COALESCE(published_at, ?), updated_at = ? WHERE id IN (${ph}) RETURNING id`,
              )
              .bind(nowIso, nowIso, ...chunk);
          default: {
            const isPin = input.action === "pin";
            const pinned = isPin ? 1 : 0;
            if (!includePinnedAt) {
              return rawDb
                .prepare(
                  `UPDATE entries SET pinned = ?, updated_at = ? WHERE id IN (${ph})${ownerClause} RETURNING id`,
                )
                .bind(
                  ...(isAny ? [pinned, nowIso, ...chunk] : [pinned, nowIso, ...chunk, user.id]),
                );
            }
            return rawDb
              .prepare(
                isPin
                  ? `UPDATE entries SET pinned = ?, pinned_at = ?, updated_at = ? WHERE id IN (${ph})${ownerClause} RETURNING id`
                  : `UPDATE entries SET pinned = ?, pinned_at = NULL, updated_at = ? WHERE id IN (${ph})${ownerClause} RETURNING id`,
              )
              .bind(
                ...(isPin
                  ? isAny
                    ? [pinned, nowIso, nowIso, ...chunk]
                    : [pinned, nowIso, nowIso, ...chunk, user.id]
                  : isAny
                    ? [pinned, nowIso, ...chunk]
                    : [pinned, nowIso, ...chunk, user.id]),
              );
          }
        }
      });
    let batchResults: D1Result<unknown>[];
    try {
      batchResults = await rawDb.batch([...buildUpdateStmts(true), epochStmt]);
    } catch (err) {
      if (!isMissingPinnedAtColumnError(err)) throw err;
      batchResults = await rawDb.batch([...buildUpdateStmts(false), epochStmt]);
    }

    const affectedIds = collectAffectedEntryIds(batchResults, 0, chunks.length);
    const cacheEpoch = parseCacheEpochFromBatchResult(
      batchResults[batchResults.length - 1] as D1Result<{ value_json?: string }> | undefined,
    );

    if (affectedIds.length > 0) {
      await c.get("pluginHost")?.kernel.events.parallel("entry:after-batch", {
        db: rawDb as never,
        env: c.env as unknown as Record<string, unknown>,
        action: input.action,
        entryIds: affectedIds,
      });
    }

    setCacheScope(c, resourceCacheScope("entry", affectedIds));
    return c.json({
      ok: true,
      action: input.action,
      affectedCount: affectedIds.length,
      affectedIds,
      cacheEpoch,
    } satisfies BatchEntriesResponse);
  });
  return app;
}
