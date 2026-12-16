import { searchEntriesFast } from "@openrin/core";
import { defineServerPlugin, type PluginMigration } from "@openrin/plugin-kernel/server";
import { deleteEntryFts, syncEntryFts } from "../../fts.ts";
import { getPluginMcpTools, type McpToolContext } from "../../mcp/tools.ts";

export const SEARCH_MIGRATIONS: readonly PluginMigration[] = [
  {
    name: "0001_init_search.sql",
    ownedTables: ["entries_fts"],
    sql: `CREATE VIRTUAL TABLE IF NOT EXISTS entries_fts USING fts5(
  entry_id UNINDEXED,
  locale UNINDEXED,
  title,
  summary,
  plain_text,
  tokenize='unicode61'
);`,
  },
];

export const searchServerPlugin = defineServerPlugin({
  id: "search",
  name: "Full-Text Search",
  description: "Multi-lingual D1 FTS5 full-text search across entries",
  defaultEnabled: true,
  ownedTables: ["entries_fts"],
  migrations: SEARCH_MIGRATIONS,
  inject: { required: ["db", "router"], optional: ["mcp"] },
  apply(ctx) {
    const db = ctx.require("db").raw as unknown as D1Database;
    const router = ctx.require("router");

    ctx.provide("search", {
      async search(query, options) {
        return searchEntriesFast(db, query, options?.locale, options?.limit);
      },
    });

    ctx.onDispose(
      router.lazy("/v1/search", () =>
        import("../../routes/search.ts").then((m) => m.createSearchRoutes()),
      ),
    );

    const syncFromDb = async (entryId: number, status: string) => {
      const trs = await db
        .prepare(
          "SELECT locale, title, summary, plain_text FROM entry_translations WHERE entry_id = ?",
        )
        .bind(entryId)
        .all<{ locale: string; title: string; summary: string; plain_text: string }>();
      const payload = (trs.results ?? []).map((t) => ({
        locale: t.locale,
        title: t.title,
        summary: t.summary,
        plainText: t.plain_text,
      }));
      await syncEntryFts(db, entryId, status, payload).catch(() => {});
    };

    ctx.on("entry:after-create", async ({ entryId, status }) => {
      if (status === "published") {
        await syncFromDb(entryId, status);
      }
    });

    ctx.on("entry:after-update", async ({ entryId, status }) => {
      if (status === "published") {
        await syncFromDb(entryId, status);
      } else {
        await deleteEntryFts(db, entryId).catch(() => {});
      }
    });

    ctx.on("entry:after-delete", async ({ entryId }) => {
      await deleteEntryFts(db, entryId).catch(() => {});
    });

    ctx.inject(["mcp"], (mcpCtx) => {
      const mcp = mcpCtx.require("mcp");
      for (const tool of getPluginMcpTools("search")) {
        mcpCtx.onDispose(
          mcp.registerTool({
            name: tool.name,
            description: tool.description,
            inputSchema: tool.inputSchema,
            mutating: tool.mutating,
            anyPermissions: tool.anyPermissions,
            execute: (args, execCtx) =>
              tool.execute(args, {
                ...execCtx,
                db: execCtx.rawDb as unknown as McpToolContext["db"],
                rawDb: execCtx.rawDb as unknown as D1Database,
              }),
          }),
        );
      }
    });
  },
});

export default searchServerPlugin;
