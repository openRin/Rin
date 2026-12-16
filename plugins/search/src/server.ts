import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import { getPluginMcpTools, type McpToolContext } from "@openrin/server/mcp-tools";
import { SEARCH_MIGRATIONS } from "./migrations.ts";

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
    const db = ctx.require("db").raw as unknown as D1Database;
    const router = ctx.require("router");

    ctx.provide("search", {
      async search(query, options) {
        const { searchEntriesFast } = await import("@openrin/core/fast-reader");
        return searchEntriesFast(db, query, options?.locale, options?.limit);
      },
    });

    ctx.onDispose(
      router.lazy("/v1/search", () => import("./routes.ts").then((m) => m.createSearchRoutes())),
    );

    const syncFromDb = async (entryId: number, status: string) => {
      const [{ syncEntryFts }, trs] = await Promise.all([
        import("@openrin/server/plugin-helpers"),
        db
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
        const { deleteEntryFts } = await import("@openrin/server/plugin-helpers");
        await deleteEntryFts(db, entryId).catch(() => {});
      }
    });

    ctx.on("entry:after-delete", async ({ entryId }) => {
      const { deleteEntryFts } = await import("@openrin/server/plugin-helpers");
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
