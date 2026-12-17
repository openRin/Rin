import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import { registerPluginMcpTools } from "@openrin/server/mcp-tools";
import { ANALYTICS_MIGRATIONS } from "./migrations.ts";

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
        import("@openrin/server/analytics").then((m) => m.createPublicAnalyticsRoutes()),
      ),
    );
    ctx.onDispose(
      router.lazy("/v1/admin/analytics", () =>
        import("./routes.ts").then((m) => m.createAdminAnalyticsRoutes()),
      ),
    );

    registerPluginMcpTools(ctx, "analytics");
  },
});
