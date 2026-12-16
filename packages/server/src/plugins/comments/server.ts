import { defineServerPlugin, type PluginMigration } from "@openrin/plugin-kernel/server";
import { getPluginMcpTools, type McpToolContext } from "../../mcp/tools.ts";

export const COMMENTS_MIGRATIONS: readonly PluginMigration[] = [
  {
    name: "0001_init_comments.sql",
    ownedTables: ["comments"],
    sql: `CREATE TABLE IF NOT EXISTS comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
  entry_id INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  parent_id INTEGER,
  guest_name TEXT DEFAULT '' NOT NULL,
  guest_email TEXT DEFAULT '' NOT NULL,
  guest_website TEXT DEFAULT '' NOT NULL,
  content TEXT NOT NULL,
  status TEXT DEFAULT 'pending' NOT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
CREATE INDEX IF NOT EXISTS comments_entry_status_idx ON comments (entry_id, status, created_at);`,
  },
];

export const commentsServerPlugin = defineServerPlugin({
  id: "comments",
  name: "Comments",
  description: "Guest and member discussions with moderation and notifications",
  defaultEnabled: true,
  ownedTables: ["comments"],
  migrations: COMMENTS_MIGRATIONS,
  inject: { required: ["router"], optional: ["notifier", "mcp"] },
  apply(ctx) {
    const router = ctx.require("router");

    ctx.onDispose(
      router.lazy("/v1/comments", () =>
        import("../../routes/comments.ts").then((m) => m.createPublicCommentsRoutes()),
      ),
    );
    ctx.onDispose(
      router.lazy("/v1/admin/comments", () =>
        import("../../routes/comments.ts").then((m) => m.createAdminCommentsRoutes()),
      ),
    );

    ctx.inject(["mcp"], (mcpCtx) => {
      const mcp = mcpCtx.require("mcp");
      for (const tool of getPluginMcpTools("comments")) {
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

export default commentsServerPlugin;
