import "@openrin/blog-core/events";
import { chunkArray } from "@openrin/db";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import { registerMcpToolList } from "@openrin/server/mcp-helpers";
import { SEARCH_MIGRATIONS } from "./migrations.ts";
import { SEARCH_MCP_TOOLS } from "./server/mcp-tools.ts";

export { SEARCH_MIGRATIONS };

export default defineServerPlugin({
  id: "search",
  name: "Full-Text Search",
  description: "Multi-lingual D1 FTS5 full-text search across entries",
  defaultEnabled: true,
  ownedTables: ["entries_fts"],
  migrations: SEARCH_MIGRATIONS,
  inject: { required: ["db", "router"], optional: ["mcp"] },
  apply(ctx) {
    const dbSvc = ctx.require("db");
    const router = ctx.require("router");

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
            "SELECT locale, title, summary, plain_text FROM entry_translations WHERE entry_id = ?",
          )
          .bind(entryId)
          .all<{ locale: string; title: string; summary: string; plain_text: string }>(),
      ]);
      const payload = (trs.results ?? []).map((t) => ({
        locale: t.locale,
        title: t.title,
        summary: t.summary,
        plainText: t.plain_text,
      }));
      await syncEntryFts(targetDb, entryId, status, payload).catch(() => {});
    };

    ctx.on("entry:after-create", async ({ entryId, status, db: reqDb }) => {
      if (status === "published") {
        await syncFromDb((reqDb ?? dbSvc.raw) as unknown as D1Database, entryId, status);
      }
    });

    ctx.on("entry:after-update", async ({ entryId, status, db: reqDb }) => {
      const targetDb = (reqDb ?? dbSvc.raw) as unknown as D1Database;
      if (status === "published") {
        await syncFromDb(targetDb, entryId, status);
      } else {
        const { deleteEntryFts } = await import("@openrin/blog-core/entry-fts");
        await deleteEntryFts(targetDb, entryId).catch(() => {});
      }
    });

    ctx.on("entry:after-delete", async ({ entryId, db: reqDb }) => {
      const { deleteEntryFts } = await import("@openrin/blog-core/entry-fts");
      await deleteEntryFts((reqDb ?? dbSvc.raw) as unknown as D1Database, entryId).catch(() => {});
    });

    ctx.on("entry:after-batch", async ({ action, entryIds, db: reqDb }) => {
      if (entryIds.length === 0) return;
      const targetDb = (reqDb ?? dbSvc.raw) as unknown as D1Database;
      const chunks = chunkArray(entryIds, 80);
      if (action === "delete" || action === "unpublish") {
        await targetDb
          .batch(
            chunks.map((chunk) =>
              targetDb
                .prepare(
                  `DELETE FROM entries_fts WHERE entry_id IN (${chunk.map(() => "?").join(", ")})`,
                )
                .bind(...chunk),
            ),
          )
          .catch(() => {});
      } else if (action === "publish") {
        try {
          await targetDb.batch(
            chunks.map((chunk) =>
              targetDb
                .prepare(
                  `DELETE FROM entries_fts WHERE entry_id IN (${chunk.map(() => "?").join(", ")})`,
                )
                .bind(...chunk),
            ),
          );
          const trBatches = await targetDb.batch(
            chunks.map((chunk) =>
              targetDb
                .prepare(
                  `SELECT entry_id, locale, title, summary, plain_text FROM entry_translations WHERE entry_id IN (${chunk.map(() => "?").join(", ")})`,
                )
                .bind(...chunk),
            ),
          );
          const insertStmts: D1PreparedStatement[] = [];
          for (const res of trBatches) {
            for (const row of (res.results ?? []) as Array<{
              entry_id: number;
              locale: string;
              title: string;
              summary: string;
              plain_text: string;
            }>) {
              insertStmts.push(
                targetDb
                  .prepare(
                    "INSERT INTO entries_fts (entry_id, locale, title, summary, plain_text) VALUES (?, ?, ?, ?, ?)",
                  )
                  .bind(
                    row.entry_id,
                    row.locale,
                    row.title ?? "",
                    row.summary ?? "",
                    row.plain_text ?? "",
                  ),
              );
            }
          }
          for (const stmtChunk of chunkArray(insertStmts, 80)) {
            await targetDb.batch(stmtChunk);
          }
        } catch {
          // Best-effort FTS batch sync
        }
      }
    });

    registerMcpToolList(ctx, SEARCH_MCP_TOOLS);
  },
});
