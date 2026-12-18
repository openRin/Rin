import { type BatchEntriesResponse, BatchEntriesSchema } from "@openrin/blog-core/contracts";
import type { InferOutput } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import {
  hasPermission,
  parseCacheEpochFromBatchResult,
  prepareCacheEpochBumpStatement,
} from "@openrin/core";
import { chunkArray } from "@openrin/db";
import type { ServerEnv } from "@openrin/server";
import { AppError, validateJson } from "@openrin/server/errors";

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

function collectAffectedEntries(
  batchResults: D1Result[],
  startIndex: number,
  chunkCount: number,
): { affectedIds: number[]; hasPage: boolean } {
  const affectedIds: number[] = [];
  let hasPage = false;
  for (let i = startIndex; i < startIndex + chunkCount; i++) {
    const rows = (batchResults[i]?.results ?? []) as Array<{ id?: number; type?: string }>;
    for (const row of rows) {
      if (typeof row.id === "number") affectedIds.push(row.id);
      if (row.type === "page") hasPage = true;
    }
  }
  return { affectedIds, hasPage };
}

export function createEntryBulkRouter(): Router<ServerEnv> {
  const app = new Router<ServerEnv>();
  app.post("/", validateJson(BatchEntriesSchema, "entries.invalidBatchPayload"), async (c) => {
    const user = c.get("user")!;
    const isAny = hasPermission(user.role, "entries:manage:any");
    const isOwn = hasPermission(user.role, "entries:manage:own");
    if (!isAny && !isOwn) {
      throw new AppError("FORBIDDEN", 403, "entries.insufficientPermission");
    }

    const rawDb = c.get("rawDb");
    const input = c.req.valid<InferOutput<typeof BatchEntriesSchema>>("json");
    const uniqueIds = [...new Set(input.ids)];
    const nowIso = new Date().toISOString();

    const targetIds =
      input.action === "pin" || input.action === "unpin"
        ? uniqueIds
        : await resolveTargetEntryIds(rawDb, uniqueIds, user.id, isAny);

    if (targetIds.length === 0) {
      c.header("X-Rin-Cache-Scope", "none");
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
    let batchResults: D1Result[];

    if (input.action === "delete") {
      const deleteStmts = chunks.map((chunk) => {
        const placeholders = chunk.map(() => "?").join(", ");
        return rawDb
          .prepare(`DELETE FROM entries WHERE id IN (${placeholders}) RETURNING id, type`)
          .bind(...chunk);
      });
      batchResults = await rawDb.batch([...deleteStmts, epochStmt]);
    } else if (input.action === "unpublish") {
      const updateStmts = chunks.map((chunk) => {
        const placeholders = chunk.map(() => "?").join(", ");
        return rawDb
          .prepare(
            `UPDATE entries SET status = 'draft', updated_at = ? WHERE id IN (${placeholders}) RETURNING id, type`,
          )
          .bind(nowIso, ...chunk);
      });
      batchResults = await rawDb.batch([...updateStmts, epochStmt]);
    } else if (input.action === "publish") {
      const updateStmts = chunks.map((chunk) => {
        const placeholders = chunk.map(() => "?").join(", ");
        return rawDb
          .prepare(
            `UPDATE entries SET status = 'published', published_at = COALESCE(published_at, ?), updated_at = ? WHERE id IN (${placeholders}) RETURNING id, type`,
          )
          .bind(nowIso, nowIso, ...chunk);
      });
      batchResults = await rawDb.batch([...updateStmts, epochStmt]);
    } else {
      const pinned = input.action === "pin" ? 1 : 0;
      const ownerClause = isAny ? "" : " AND author_id = ?";
      const updateStmts = chunks.map((chunk) => {
        const placeholders = chunk.map(() => "?").join(", ");
        const args = isAny ? [pinned, nowIso, ...chunk] : [pinned, nowIso, ...chunk, user.id];
        return rawDb
          .prepare(
            `UPDATE entries SET pinned = ?, updated_at = ? WHERE id IN (${placeholders})${ownerClause} RETURNING id, type`,
          )
          .bind(...args);
      });
      batchResults = await rawDb.batch([...updateStmts, epochStmt]);
    }

    const { affectedIds, hasPage } = collectAffectedEntries(batchResults, 0, chunks.length);
    const cacheEpoch = parseCacheEpochFromBatchResult(
      batchResults[batchResults.length - 1] as D1Result<{ value_json?: string }> | undefined,
    );

    if (affectedIds.length > 0) {
      await c.get("pluginHost")?.kernel.events.parallel("entry:after-batch", {
        db: rawDb as never,
        action: input.action,
        entryIds: affectedIds,
      });
    }

    const cacheScope =
      affectedIds.length === 0 ? "none" : hasPage ? "full" : `entry:${affectedIds.join(",")}`;
    c.header("X-Rin-Cache-Scope", cacheScope);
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
