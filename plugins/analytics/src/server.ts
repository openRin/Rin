import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import { registerMcpToolList } from "@openrin/server/mcp-helpers";
import { ANALYTICS_MCP_TOOLS } from "./mcp-tools.ts";
import { ANALYTICS_MIGRATIONS } from "./migrations.ts";

import type { AnalyticsVisitSink } from "./routes-public.ts";

export { ANALYTICS_MIGRATIONS };

export default defineServerPlugin({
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
        import("./routes-public.ts").then((m) =>
          m.createPublicAnalyticsRoutes(
            () =>
              (ctx.service("analytics-insights-sink" as never) as AnalyticsVisitSink | undefined) ??
              null,
          ),
        ),
      ),
    );
    ctx.onDispose(
      router.lazy("/v1/admin/analytics", () =>
        import("./routes.ts").then((m) => m.createAdminAnalyticsRoutes()),
      ),
    );

    registerMcpToolList(ctx, ANALYTICS_MCP_TOOLS);
  },
});
