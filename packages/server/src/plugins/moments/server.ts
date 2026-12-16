import { defineServerPlugin, type PluginMigration } from "@openrin/plugin-kernel/server";
import { getPluginMcpTools, type McpToolContext } from "../../mcp/tools.ts";

export const MOMENTS_MIGRATIONS: readonly PluginMigration[] = [
  {
    name: "0001_init_moments.sql",
    ownedTables: ["moments"],
    sql: `CREATE TABLE IF NOT EXISTS moments (
  id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
  author_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  content_md TEXT NOT NULL,
  rendered_html TEXT NOT NULL,
  media_json TEXT DEFAULT '[]' NOT NULL,
  translations_json TEXT DEFAULT '{}' NOT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
CREATE INDEX IF NOT EXISTS moments_created_idx ON moments (created_at);`,
  },
];

export const momentsServerPlugin = defineServerPlugin({
  id: "moments",
  name: "Moments",
  description: "Lightweight short-form status stream and microblog",
  defaultEnabled: true,
  ownedTables: ["moments"],
  migrations: MOMENTS_MIGRATIONS,
  inject: { required: ["router"], optional: ["mcp"] },
  apply(ctx) {
    const router = ctx.require("router");
    ctx.onDispose(
      router.lazy("/v1/moments", () =>
        import("../../routes/moments.ts").then((m) => m.createMomentsRoutes()),
      ),
    );

    ctx.on("sitemap:urls", (urls) => [
      ...urls,
      { path: "/moments", changefreq: "daily", priority: 0.6 },
    ]);

    ctx.inject(["mcp"], (mcpCtx) => {
      const mcp = mcpCtx.require("mcp");
      for (const tool of getPluginMcpTools("moments")) {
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

export default momentsServerPlugin;
