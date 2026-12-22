import { registerBlogPermissions } from "@openrin/blog-core/rbac";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import { registerMcpToolList } from "@openrin/server/mcp-helpers";
import { registerAnalyticsServerErrors } from "./i18n/server-errors.ts";
import { ANALYTICS_MIGRATIONS } from "./migrations.ts";
import { ANALYTICS_MCP_TOOLS } from "./server/mcp-tools.ts";

import type { AnalyticsVisitSink } from "./server/routes-public.ts";

registerBlogPermissions();
registerAnalyticsServerErrors();

export { ANALYTICS_MIGRATIONS };

export default defineServerPlugin({
  id: "analytics",
  name: "Analytics",
  description: "Privacy-first PV counter and HyperLogLog UV estimation",
  defaultEnabled: true,
  ownedTables: ["entry_stats"],
  migrations: ANALYTICS_MIGRATIONS,
  inject: { required: ["router"], optional: ["mcp", "cache"] },
  apply(ctx) {
    const router = ctx.require("router");

    ctx.onDispose(
      router.lazy("/v1/analytics", () =>
        import("./server/routes-public.ts").then((m) =>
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
        import("./server/routes.ts").then((m) => m.createAdminAnalyticsRoutes()),
      ),
    );

    registerMcpToolList(ctx, ANALYTICS_MCP_TOOLS);

    ctx.inject(["cache"], (cacheCtx) => {
      const cache = cacheCtx.require("cache");
      if (cache.registerTableProvenance) {
        cacheCtx.onDispose(
          cache.registerTableProvenance({
            table: "entry_stats",
            ignore: true,
            privateFallback: true,
          }),
        );
      }
    });
  },
});
