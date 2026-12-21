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

function collectAffectedEntryRows(
  batchResults: D1Result[],
  startIndex: number,
  chunkCount: number,
): Array<{ id: number; status?: string }> {
  const affected: Array<{ id: number; status?: string }> = [];
  for (let i = startIndex; i < startIndex + chunkCount; i++) {
    const rows = (batchResults[i]?.results ?? []) as Array<{ id?: number; status?: string }>;
    for (const row of rows) {
      if (typeof row.id === "number") affected.push({ id: row.id, status: row.status });
    }
  }
  return affected;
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
    const prePubStmts =
      input.action === "unpublish"
        ? chunks.map((chunk) => {
            const ph = chunk.map(() => "?").join(", ");
            const ownerArgs = isAny ? [] : [user.id];
            return rawDb
              .prepare(
                `SELECT id FROM entries WHERE id IN (${ph}) AND status = 'published'${ownerClause}`,
              )
              .bind(...chunk, ...ownerArgs);
          })
        : [];
    const buildUpdateStmts = (includePinnedAt: boolean) =>
      chunks.map((chunk) => {
        const ph = chunk.map(() => "?").join(", ");
        const ownerArgs = isAny ? [] : [user.id];
        switch (input.action) {
          case "delete":
            return rawDb
              .prepare(`DELETE FROM entries WHERE id IN (${ph})${ownerClause} RETURNING id, status`)
              .bind(...chunk, ...ownerArgs);
          case "unpublish":
            return rawDb
              .prepare(
                `UPDATE entries SET status = 'draft', updated_at = ? WHERE id IN (${ph}) AND status != 'draft'${ownerClause} RETURNING id, status`,
              )
              .bind(nowIso, ...chunk, ...ownerArgs);
          case "publish":
            return rawDb
              .prepare(
                `UPDATE entries SET status = 'published', published_at = COALESCE(published_at, ?), updated_at = ? WHERE id IN (${ph}) AND status != 'published'${ownerClause} RETURNING id, status`,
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
                `UPDATE entries SET pinned = ?${pinnedAtSql}, updated_at = ? WHERE id IN (${ph}) AND pinned != ?${ownerClause} RETURNING id, status`,
              )
              .bind(...args);
          }
        }
      });
    let batchResults: D1Result<unknown>[];
    try {
      batchResults = await rawDb.batch([...prePubStmts, ...buildUpdateStmts(true)]);
    } catch (err) {
      if (!isMissingPinnedAtColumnError(err)) throw err;
      batchResults = await rawDb.batch([...prePubStmts, ...buildUpdateStmts(false)]);
    }

    const prePublishedIds =
      prePubStmts.length > 0
        ? new Set(collectAffectedEntryRows(batchResults, 0, prePubStmts.length).map((r) => r.id))
        : null;
    const affectedRows = collectAffectedEntryRows(batchResults, prePubStmts.length, chunks.length);
    const affectedIds = affectedRows.map((r) => r.id);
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

    const publicAffectedIds =
      input.action === "publish"
        ? affectedIds
        : input.action === "unpublish"
          ? affectedIds.filter((id) => prePublishedIds?.has(id))
          : affectedRows.filter((r) => r.status === "published").map((r) => r.id);

    let cacheEpoch = 0;
    if (publicAffectedIds.length > 0) {
      const epochResult = (await epochStmt.run()) as D1Result<{ value_json?: string }>;
      cacheEpoch = parseCacheEpochFromBatchResult(epochResult);
    }

    await c.get("pluginHost")?.kernel.events.parallel("entry:after-batch", {
      db: rawDb as never,
      env: c.env as unknown as Record<string, unknown>,
      action: input.action,
      entryIds: affectedIds,
    });

    setCacheScope(
      c,
      publicAffectedIds.length > 0 ? resourceCacheScope("entry", publicAffectedIds) : "none",
    );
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
