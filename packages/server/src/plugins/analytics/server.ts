import { defineServerPlugin, type PluginMigration } from "@openrin/plugin-kernel/server";
import { getPluginMcpTools, type McpToolContext } from "../../mcp/tools.ts";

export const ANALYTICS_MIGRATIONS: readonly PluginMigration[] = [
  {
    name: "0001_init_analytics.sql",
    ownedTables: ["entry_stats"],
    sql: `CREATE TABLE IF NOT EXISTS entry_stats (
  entry_id INTEGER PRIMARY KEY NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  pv INTEGER DEFAULT 0 NOT NULL,
  hll_data TEXT DEFAULT '' NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);`,
  },
];

export const analyticsServerPlugin = defineServerPlugin({
  id: "analytics",
  name: "Analytics",
  description: "Privacy-first PV counter and HyperLogLog UV estimation",
  defaultEnabled: true,
  ownedTables: ["entry_stats"],
  migrations: ANALYTICS_MIGRATIONS,
  inject: { required: ["router"], optional: ["mcp"] },
  apply(ctx) {
    const router = ctx.require("router");

    ctx.provide("analytics", {
      async recordVisit() {
        // Public analytics route handles batched PV/UV and Analytics Engine writes.
      },
    });

    ctx.onDispose(
      router.lazy("/v1/analytics", () =>
        import("../../routes/analytics-public.ts").then((m) => m.createPublicAnalyticsRoutes()),
      ),
    );
    ctx.onDispose(
      router.lazy("/v1/admin/analytics", () =>
        import("../../routes/analytics.ts").then((m) => m.createAdminAnalyticsRoutes()),
      ),
    );

    ctx.inject(["mcp"], (mcpCtx) => {
      const mcp = mcpCtx.require("mcp");
      for (const tool of getPluginMcpTools("analytics")) {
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

export default analyticsServerPlugin;
