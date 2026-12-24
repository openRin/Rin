import { isMissingAllowRawHtmlColumnError } from "@openrin/blog-core";
import { type BatchEntriesResponse, BatchEntriesSchema } from "@openrin/blog-core/contracts";
import type { InferOutput } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import {
  hasPermission,
  isAdmin,
  isMissingTableError,
  parseCacheEpochFromBatchResult,
  prepareCacheEpochBumpStatement,
} from "@openrin/core";
import { chunkArray } from "@openrin/db";
import type { ServerEnv } from "@openrin/server";
import { AppError, validateJson } from "@openrin/server/errors";
import { createBackgroundJob, finishJob } from "@openrin/server/task-manager";
import {
  type BackgroundTaskPayload,
  enqueueTaskBatch,
  requireTaskQueue,
} from "@openrin/server/task-queue";
import { captureEntryWrites } from "../provenance.ts";
import { runEntryWriteWithSchemaFallback } from "./entries-shared.ts";
import { assertCanManageEntries } from "./entries-stale-renders.ts";
import { COMPILE_TRANSLATION_TASK, computeContentHash } from "./translation-compile-constants.ts";

function collectAffectedEntryRows(
  batchResults: D1Result[],
  startIndex: number,
  chunkCount: number,
): Array<{ id: number; status?: string; listed?: number | boolean }> {
  const affected: Array<{ id: number; status?: string; listed?: number | boolean }> = [];
  for (let i = startIndex; i < startIndex + chunkCount; i++) {
    const rows = (batchResults[i]?.results ?? []) as Array<{
      id?: number;
      status?: string;
      listed?: number | boolean;
    }>;
    for (const row of rows) {
      if (typeof row.id === "number") {
        affected.push({ id: row.id, status: row.status, listed: row.listed });
      }
    }
  }
  return affected;
}

async function enqueueBatchRawHtmlRecompile(
  c: { env: ServerEnv["Bindings"]; header: (name: string, value: string) => void },
  rawDb: D1Database,
  affectedIds: readonly number[],
  publicAffectedIds: readonly number[],
  action: "enableRawHtml" | "disableRawHtml",
  userId: number,
  nowIso: string,
): Promise<void> {
  const chunks = chunkArray(affectedIds, 80);
  const resetSqlSuffix = action === "disableRawHtml" ? "rendered_html = '', " : "";
  const resetStmts = chunks.map((chunk) => {
    const ph = chunk.map(() => "?").join(", ");
    return rawDb
      .prepare(
        `UPDATE entry_translations SET ${resetSqlSuffix}render_version = 0, updated_at = ? WHERE entry_id IN (${ph}) RETURNING entry_id`,
      )
      .bind(nowIso, ...chunk);
  });
  const selectStmts = chunks.map((chunk) => {
    const ph = chunk.map(() => "?").join(", ");
    return rawDb
      .prepare(
        `SELECT entry_id, locale, content_md FROM entry_translations WHERE entry_id IN (${ph}) ORDER BY entry_id ASC, sort_order ASC, id ASC`,
      )
      .bind(...chunk);
  });
  const batchResults = await rawDb.batch([...resetStmts, ...selectStmts]);
  const translationRows = batchResults
    .slice(resetStmts.length)
    .flatMap(
      (res) =>
        (res?.results ?? []) as Array<{ entry_id: number; locale: string; content_md: string }>,
    );

  const tasks = await Promise.all(
    translationRows.map(async (row) => {
      const contentHash = await computeContentHash(row.content_md);
      return {
        type: COMPILE_TRANSLATION_TASK,
        data: { entryId: row.entry_id, locale: row.locale, contentHash },
      };
    }),
  );

  if (tasks.length === 0) return;

  const cacheScope = publicAffectedIds.length > 0 ? `entry:${publicAffectedIds.join(",")}` : "none";
  let job: { id: string; generation: number } | null = null;
  try {
    job = await createBackgroundJob(rawDb, {
      type: COMPILE_TRANSLATION_TASK,
      pluginId: "entries",
      title: "adminEntries.taskCompile",
      permission: "entries:manage:any",
      createdBy: userId,
      total: tasks.length,
      status: "queued",
      cacheScope,
      meta: { entryIds: [...affectedIds], action },
    });
  } catch (err) {
    if (!isMissingTableError(err)) {
      console.warn("[entries] Failed to create batch compile background job:", err);
    }
  }

  const payloads: BackgroundTaskPayload[] = tasks.map((task) => ({
    type: task.type,
    data: task.data,
    ...(job ? { _job: { id: job.id, generation: job.generation, managed: true } } : {}),
  }));

  try {
    await enqueueTaskBatch(c.env, payloads);
  } catch (err) {
    if (job) {
      await finishJob(rawDb, job.id, "failed", {
        error: err instanceof Error ? err.message : String(err),
      }).catch((finishErr) => {
        console.warn("[entries] Failed to mark batch compile job failed:", finishErr);
      });
    }
    throw err;
  }

  if (publicAffectedIds.length > 0) {
    c.header("X-Rin-Task-Defer-Mirror", "1");
  }
}

export function createEntryBulkRouter(): Router<ServerEnv> {
  const app = new Router<ServerEnv>();
  app.post("/", validateJson(BatchEntriesSchema, "entries.invalidBatchPayload"), async (c) => {
    const user = c.get("user")!;
    assertCanManageEntries(user.role);
    const isAny = hasPermission(user.role, "entries:manage:any");

    const rawDb = c.get("rawDb");
    const input = c.req.valid<InferOutput<typeof BatchEntriesSchema>>("json");
    const isRawHtmlAction = input.action === "enableRawHtml" || input.action === "disableRawHtml";
    if (isRawHtmlAction && !isAdmin(user.role)) {
      throw new AppError("FORBIDDEN", 403, "entries.rawHtmlAdminOnly");
    }
    if (isRawHtmlAction) {
      requireTaskQueue(c.env);
    }

    const uniqueIds = [...new Set(input.ids)];
    const nowIso = new Date().toISOString();

    const targetIds = uniqueIds;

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
              .prepare(
                `DELETE FROM entries WHERE id IN (${ph})${ownerClause} RETURNING id, status, listed`,
              )
              .bind(...chunk, ...ownerArgs);
          case "unpublish":
            return rawDb
              .prepare(
                `UPDATE entries SET status = 'draft', updated_at = ? WHERE id IN (${ph}) AND status != 'draft'${ownerClause} RETURNING id, status, listed`,
              )
              .bind(nowIso, ...chunk, ...ownerArgs);
          case "publish":
            return rawDb
              .prepare(
                `UPDATE entries SET status = 'published', published_at = COALESCE(published_at, ?), updated_at = ? WHERE id IN (${ph}) AND status != 'published'${ownerClause} RETURNING id, status, listed`,
              )
              .bind(nowIso, nowIso, ...chunk, ...ownerArgs);
          case "enableRawHtml":
          case "disableRawHtml": {
            const rawVal = input.action === "enableRawHtml" ? 1 : 0;
            return rawDb
              .prepare(
                `UPDATE entries SET allow_raw_html = ?, updated_at = ? WHERE id IN (${ph}) AND (COALESCE(allow_raw_html, 0) != ? OR EXISTS (SELECT 1 FROM entry_translations t WHERE t.entry_id = entries.id AND t.render_version = 0))${ownerClause} RETURNING id, status, listed`,
              )
              .bind(rawVal, nowIso, ...chunk, rawVal, ...ownerArgs);
          }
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
                `UPDATE entries SET pinned = ?${pinnedAtSql}, updated_at = ? WHERE id IN (${ph}) AND pinned != ?${ownerClause} RETURNING id, status, listed`,
              )
              .bind(...args);
          }
        }
      });
    const finishWrites = captureEntryWrites(c.get("writeProvenance"));
    const batchResults = await runEntryWriteWithSchemaFallback(
      rawDb,
      (includePinnedAt) => rawDb.batch([...prePubStmts, ...buildUpdateStmts(includePinnedAt)]),
      (err) => {
        if (isRawHtmlAction && isMissingAllowRawHtmlColumnError(err)) {
          throw new AppError("BAD_REQUEST", 400, "entries.rawHtmlMigrationRequired");
        }
        throw err;
      },
    );

    const prePublishedIds =
      prePubStmts.length > 0
        ? new Set(collectAffectedEntryRows(batchResults, 0, prePubStmts.length).map((r) => r.id))
        : null;
    const affectedRows = collectAffectedEntryRows(batchResults, prePubStmts.length, chunks.length);
    const affectedIds = affectedRows.map((r) => r.id);
    if (affectedIds.length === 0) {
      finishWrites([], []);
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

    if (input.action === "enableRawHtml" || input.action === "disableRawHtml") {
      await enqueueBatchRawHtmlRecompile(
        c,
        rawDb,
        affectedIds,
        publicAffectedIds,
        input.action,
        user.id,
        nowIso,
      );
    }

    const listedAffectedIds =
      input.action === "publish"
        ? affectedRows.filter((r) => Boolean(r.listed)).map((r) => r.id)
        : input.action === "unpublish"
          ? affectedRows
              .filter((r) => prePublishedIds?.has(r.id) && Boolean(r.listed))
              .map((r) => r.id)
          : affectedRows
              .filter((r) => r.status === "published" && Boolean(r.listed))
              .map((r) => r.id);

    finishWrites(affectedIds, publicAffectedIds, listedAffectedIds);
    await c.get("pluginHost")?.kernel.events.parallel("entry:after-batch", {
      db: rawDb as never,
      env: c.env as unknown as Record<string, unknown>,
      action: input.action,
      entryIds: affectedIds,
    });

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
