import "@openrin/blog-core/events";
import { batchStatements, chunkArray } from "@openrin/db";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import type { RinEnv } from "@openrin/server";
import { resolveTaskQueue } from "@openrin/server/bindings";
import { registerMcpToolList } from "@openrin/server/mcp-helpers";
import { enqueueTaskBatch } from "@openrin/server/task-queue";
import { SEARCH_MIGRATIONS } from "./migrations.ts";
import { SEARCH_MCP_TOOLS } from "./server/mcp-tools.ts";

export { SEARCH_MIGRATIONS };

const FTS_BATCH_QUEUE_THRESHOLD = 40;
const FTS_BATCH_QUEUE_CHUNK = 40;

function isMissingFtsError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /(?:no such table:\s*(?:main\.)?entries_fts|no such module:\s*fts5)/i.test(msg);
}

function handleFtsSyncError(op: string, err: unknown): void {
  if (isMissingFtsError(err)) return;
  console.error(`[search] FTS ${op} failed:`, err);
  throw err;
}

async function syncEntryFtsBatch(
  targetDb: D1Database,
  action: string,
  entryIds: readonly number[],
): Promise<void> {
  if (entryIds.length === 0) return;
  const chunks = chunkArray(entryIds, 80);
  if (action === "delete" || action === "unpublish") {
    await batchStatements(
      targetDb,
      chunks.map((chunk) =>
        targetDb
          .prepare(`DELETE FROM entries_fts WHERE entry_id IN (${chunk.map(() => "?").join(", ")})`)
          .bind(...chunk),
      ),
      50,
    ).catch((err) => handleFtsSyncError(`batch ${action}`, err));
  } else if (action === "publish") {
    try {
      await batchStatements(
        targetDb,
        chunks.map((chunk) =>
          targetDb
            .prepare(
              `DELETE FROM entries_fts WHERE entry_id IN (${chunk.map(() => "?").join(", ")})`,
            )
            .bind(...chunk),
        ),
        50,
      );
      await batchStatements(
        targetDb,
        chunks.map((chunk) =>
          targetDb
            .prepare(
              `INSERT OR REPLACE INTO entries_fts (rowid, entry_id, locale, title, summary, plain_text) ` +
                `SELECT id, entry_id, locale, title, summary, plain_text FROM entry_translations WHERE entry_id IN (${chunk.map(() => "?").join(", ")})`,
            )
            .bind(...chunk),
        ),
        50,
      );
    } catch (err) {
      handleFtsSyncError("batch publish", err);
    }
  }
}

export default defineServerPlugin({
  id: "search",
  name: "Full-Text Search",
  description: "Multi-lingual D1 FTS5 full-text search across entries",
  defaultEnabled: true,
  ownedTables: ["entries_fts"],
  migrations: SEARCH_MIGRATIONS,
  inject: { required: ["db", "router"], optional: ["mcp", "queue", "cache"] },
  apply(ctx) {
    const dbSvc = ctx.require("db");
    const router = ctx.require("router");

    ctx.inject(["cache"], (cacheCtx) => {
      const cache = cacheCtx.require("cache");
      if (cache.registerTableProvenance) {
        cacheCtx.onDispose(
          cache.registerTableProvenance({
            table: "entries_fts",
            ignore: true,
            privateFallback: true,
          }),
        );
        cacheCtx.onDispose(
          cache.registerTableProvenance({
            tablePrefix: "entries_fts_",
            ignore: true,
            privateFallback: true,
          }),
        );
      }
    });

    ctx.provide("search", {
      async search(query, options) {
        const { searchEntriesFast } = await import("./server/fast-search.ts");
        return searchEntriesFast(
          dbSvc.raw as unknown as D1Database,
          query,
          options?.locale,
          options?.limit,
        );
      },
    });

    ctx.onDispose(
      router.lazy("/v1/search", () =>
        import("./server/routes.ts").then((m) => m.createSearchRoutes()),
      ),
    );

    const syncFromDb = async (targetDb: D1Database, entryId: number, status: string) => {
      const [{ syncEntryFts }, trs] = await Promise.all([
        import("@openrin/blog-core/entry-fts"),
        targetDb
          .prepare(
            "SELECT id, locale, title, summary, plain_text FROM entry_translations WHERE entry_id = ?",
          )
          .bind(entryId)
          .all<{
            id: number;
            locale: string;
            title: string;
            summary: string;
            plain_text: string;
          }>(),
      ]);
      const payload = (trs.results ?? []).map((t) => ({
        id: t.id,
        locale: t.locale,
        title: t.title,
        summary: t.summary,
        plainText: t.plain_text,
      }));
      await syncEntryFts(targetDb, entryId, status, payload).catch((err) =>
        handleFtsSyncError(`sync entry ${entryId}`, err),
      );
    };

    ctx.on("entry:after-create", async ({ entryId, status, db: reqDb }) => {
      if (status === "published") {
        await syncFromDb((reqDb ?? dbSvc.raw) as unknown as D1Database, entryId, status);
      }
    });

    ctx.on("entry:after-update", async ({ entryId, status, skipFtsSync, db: reqDb }) => {
      if (skipFtsSync) return;
      const targetDb = (reqDb ?? dbSvc.raw) as unknown as D1Database;
      if (status === "published") {
        await syncFromDb(targetDb, entryId, status);
      } else {
        const { deleteEntryFts } = await import("@openrin/blog-core/entry-fts");
        await deleteEntryFts(targetDb, entryId).catch((err) =>
          handleFtsSyncError(`delete entry ${entryId}`, err),
        );
      }
    });

    ctx.on("entry:after-delete", async ({ entryId, db: reqDb }) => {
      const { deleteEntryFts } = await import("@openrin/blog-core/entry-fts");
      await deleteEntryFts((reqDb ?? dbSvc.raw) as unknown as D1Database, entryId).catch((err) =>
        handleFtsSyncError(`delete entry ${entryId}`, err),
      );
    });

    ctx.on("entry:after-batch", async ({ action, entryIds, db: reqDb, env }) => {
      if (entryIds.length === 0) return;
      if (action !== "delete" && action !== "unpublish" && action !== "publish") return;
      const rinEnv = env as unknown as RinEnv | undefined;
      if (entryIds.length > FTS_BATCH_QUEUE_THRESHOLD && rinEnv && resolveTaskQueue(rinEnv)) {
        const tasks = chunkArray(entryIds, FTS_BATCH_QUEUE_CHUNK).map((chunk) => ({
          type: "search:sync-fts-batch",
          data: { action, entryIds: chunk },
        }));
        await enqueueTaskBatch(rinEnv, tasks);
        return;
      }
      const targetDb = (reqDb ?? dbSvc.raw) as unknown as D1Database;
      await syncEntryFtsBatch(targetDb, action, entryIds);
    });

    ctx.on("entry:plain-text-updated", async ({ db: reqDb, rows }) => {
      if (rows.length === 0) return;
      const targetDb = (reqDb ?? dbSvc.raw) as unknown as D1Database;
      try {
        const ftsResults = await targetDb.batch(
          rows.map((item) =>
            targetDb
              .prepare("UPDATE entries_fts SET plain_text = ? WHERE rowid = ?")
              .bind(item.plainText, item.translationId),
          ),
        );
        const fallbackStmts: D1PreparedStatement[] = [];
        for (let i = 0; i < rows.length; i++) {
          if ((ftsResults[i]?.meta?.changes ?? 0) === 0) {
            const item = rows[i]!;
            fallbackStmts.push(
              targetDb
                .prepare("UPDATE entries_fts SET plain_text = ? WHERE entry_id = ? AND locale = ?")
                .bind(item.plainText, item.entryId, item.locale),
            );
          }
        }
        if (fallbackStmts.length > 0) {
          await targetDb.batch(fallbackStmts);
        }
      } catch (err) {
        handleFtsSyncError("update plain_text", err);
      }
    });

    ctx.inject(["queue"], (qCtx) => {
      const queue = qCtx.require("queue");
      qCtx.onDispose(
        queue.register(
          "search:sync-fts-batch",
          async (data, taskCtx) => {
            const action = typeof data.action === "string" ? data.action : "";
            const rawIds = Array.isArray(data.entryIds) ? data.entryIds : [];
            const entryIds = rawIds
              .map((id) => Number(id))
              .filter((id) => Number.isInteger(id) && id > 0);
            if (entryIds.length === 0) return;
            await syncEntryFtsBatch(taskCtx.db as unknown as D1Database, action, entryIds);
          },
          {
            pluginId: "search",
            title: "Sync search index",
            permission: "entries:manage:any",
            cacheScope: "none",
            retryable: true,
          },
        ),
      );
    });

    registerMcpToolList(ctx, SEARCH_MCP_TOOLS);
  },
});
