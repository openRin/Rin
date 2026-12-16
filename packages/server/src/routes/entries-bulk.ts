import {
  type BatchEntriesResponse,
  BatchEntriesSchema,
  type InferOutput,
} from "@openrin/contracts";
import {
  hasPermission,
  parseCacheEpochFromBatchResult,
  prepareCacheEpochBumpStatement,
} from "@openrin/core";
import { chunkArray } from "@openrin/db";
import type { ServerEnv } from "../env.ts";
import { AppError, validateJson } from "../errors.ts";
import type { Router } from "../router.ts";

interface TranslationFtsRow {
  entry_id: number;
  locale: string;
  title: string;
  summary: string;
  plain_text: string;
}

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

function collectAffectedIds(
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

export function registerEntryBulkRoutes(app: Router<ServerEnv>): void {
  app.post("/batch", validateJson(BatchEntriesSchema, "entries.invalidBatchPayload"), async (c) => {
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
    let resultOffset = 0;

    if (input.action === "delete") {
      const ftsDeleteStmts = chunks.map((chunk) => {
        const placeholders = chunk.map(() => "?").join(", ");
        return rawDb
          .prepare(`DELETE FROM entries_fts WHERE entry_id IN (${placeholders})`)
          .bind(...chunk);
      });
      const deleteStmts = chunks.map((chunk) => {
        const placeholders = chunk.map(() => "?").join(", ");
        return rawDb
          .prepare(`DELETE FROM entries WHERE id IN (${placeholders}) RETURNING id`)
          .bind(...chunk);
      });
      batchResults = await rawDb.batch([...ftsDeleteStmts, ...deleteStmts, epochStmt]);
      resultOffset = ftsDeleteStmts.length;
    } else if (input.action === "unpublish") {
      const ftsDeleteStmts = chunks.map((chunk) => {
        const placeholders = chunk.map(() => "?").join(", ");
        return rawDb
          .prepare(`DELETE FROM entries_fts WHERE entry_id IN (${placeholders})`)
          .bind(...chunk);
      });
      const updateStmts = chunks.map((chunk) => {
        const placeholders = chunk.map(() => "?").join(", ");
        return rawDb
          .prepare(
            `UPDATE entries SET status = 'draft', updated_at = ? WHERE id IN (${placeholders}) RETURNING id`,
          )
          .bind(nowIso, ...chunk);
      });
      batchResults = await rawDb.batch([...ftsDeleteStmts, ...updateStmts, epochStmt]);
      resultOffset = ftsDeleteStmts.length;
    } else if (input.action === "publish") {
      const trSelectStmts = chunks.map((chunk) => {
        const placeholders = chunk.map(() => "?").join(", ");
        return rawDb
          .prepare(
            `SELECT entry_id, locale, title, summary, plain_text FROM entry_translations WHERE entry_id IN (${placeholders})`,
          )
          .bind(...chunk);
      });
      const trSelectResults = await rawDb.batch(trSelectStmts);
      const translations: TranslationFtsRow[] = [];
      for (const res of trSelectResults) {
        for (const row of (res.results ?? []) as TranslationFtsRow[]) {
          translations.push(row);
        }
      }

      const updateStmts = chunks.map((chunk) => {
        const placeholders = chunk.map(() => "?").join(", ");
        return rawDb
          .prepare(
            `UPDATE entries SET status = 'published', published_at = COALESCE(published_at, ?), updated_at = ? WHERE id IN (${placeholders}) RETURNING id`,
          )
          .bind(nowIso, nowIso, ...chunk);
      });
      const ftsDeleteStmts = chunks.map((chunk) => {
        const placeholders = chunk.map(() => "?").join(", ");
        return rawDb
          .prepare(`DELETE FROM entries_fts WHERE entry_id IN (${placeholders})`)
          .bind(...chunk);
      });
      const ftsInsertStmts = translations.map((tr) =>
        rawDb
          .prepare(
            "INSERT INTO entries_fts (entry_id, locale, title, summary, plain_text) VALUES (?, ?, ?, ?, ?)",
          )
          .bind(tr.entry_id, tr.locale, tr.title, tr.summary, tr.plain_text),
      );
      batchResults = await rawDb.batch([
        ...updateStmts,
        ...ftsDeleteStmts,
        ...ftsInsertStmts,
        epochStmt,
      ]);
      resultOffset = 0;
    } else {
      const pinned = input.action === "pin" ? 1 : 0;
      const ownerClause = isAny ? "" : " AND author_id = ?";
      const updateStmts = chunks.map((chunk) => {
        const placeholders = chunk.map(() => "?").join(", ");
        const args = isAny ? [pinned, nowIso, ...chunk] : [pinned, nowIso, ...chunk, user.id];
        return rawDb
          .prepare(
            `UPDATE entries SET pinned = ?, updated_at = ? WHERE id IN (${placeholders})${ownerClause} RETURNING id`,
          )
          .bind(...args);
      });
      batchResults = await rawDb.batch([...updateStmts, epochStmt]);
    }

    const affectedIds = collectAffectedIds(batchResults, resultOffset, chunks.length);
    const cacheEpoch = parseCacheEpochFromBatchResult(
      batchResults[batchResults.length - 1] as D1Result<{ value_json?: string }> | undefined,
    );

    return c.json({
      ok: true,
      action: input.action,
      affectedCount: affectedIds.length,
      affectedIds,
      cacheEpoch,
    } satisfies BatchEntriesResponse);
  });
}
