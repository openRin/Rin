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

    const targetIds = uniqueIds;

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
        const ownerArgs = isAny ? [] : [user.id];
        switch (input.action) {
          case "delete":
            return rawDb
              .prepare(`DELETE FROM entries WHERE id IN (${ph})${ownerClause} RETURNING id`)
              .bind(...chunk, ...ownerArgs);
          case "unpublish":
            return rawDb
              .prepare(
                `UPDATE entries SET status = 'draft', updated_at = ? WHERE id IN (${ph}) AND status != 'draft'${ownerClause} RETURNING id`,
              )
              .bind(nowIso, ...chunk, ...ownerArgs);
          case "publish":
            return rawDb
              .prepare(
                `UPDATE entries SET status = 'published', published_at = COALESCE(published_at, ?), updated_at = ? WHERE id IN (${ph}) AND status != 'published'${ownerClause} RETURNING id`,
              )
              .bind(nowIso, nowIso, ...chunk, ...ownerArgs);
          default: {
            const isPin = input.action === "pin";
            const pinnedVal = isPin ? 1 : 0;
            const pinnedAtSql = includePinnedAt
              ? isPin
                ? ", pinned_at = ?"
                : ", pinned_at = NULL"
              : "";
            const args: unknown[] =
              includePinnedAt && isPin
                ? [pinnedVal, nowIso, nowIso, ...chunk, pinnedVal, ...ownerArgs]
                : [pinnedVal, nowIso, ...chunk, pinnedVal, ...ownerArgs];
            return rawDb
              .prepare(
                `UPDATE entries SET pinned = ?${pinnedAtSql}, updated_at = ? WHERE id IN (${ph}) AND pinned != ?${ownerClause} RETURNING id`,
              )
              .bind(...args);
          }
        }
      });
    let batchResults: D1Result<unknown>[];
    try {
      batchResults = await rawDb.batch(buildUpdateStmts(true));
    } catch (err) {
      if (!isMissingPinnedAtColumnError(err)) throw err;
      batchResults = await rawDb.batch(buildUpdateStmts(false));
    }

    const affectedIds = collectAffectedEntryIds(batchResults, 0, chunks.length);
    if (affectedIds.length === 0) {
      setCacheScope(c, "none");
      return c.json({
        ok: true,
        action: input.action,
        affectedCount: 0,
        affectedIds: [],
        cacheEpoch: 0,
      } satisfies BatchEntriesResponse);
    }

    const epochResult = (await epochStmt.run()) as D1Result<{ value_json?: string }>;
    const cacheEpoch = parseCacheEpochFromBatchResult(epochResult);

    await c.get("pluginHost")?.kernel.events.parallel("entry:after-batch", {
      db: rawDb as never,
      env: c.env as unknown as Record<string, unknown>,
      action: input.action,
      entryIds: affectedIds,
    });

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
