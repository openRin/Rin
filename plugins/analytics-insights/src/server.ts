import { defineServerPlugin, type PluginMigration } from "@openrin/plugin-kernel/server";

export const ANALYTICS_INSIGHTS_MIGRATIONS: readonly PluginMigration[] = [
  {
    name: "0001_init_analytics_insights.sql",
    ownedTables: ["analytics_buckets"],
    sql: `CREATE TABLE IF NOT EXISTS analytics_buckets (
  tier INTEGER NOT NULL,
  dimension INTEGER NOT NULL,
  bucket_ts INTEGER NOT NULL,
  metric INTEGER NOT NULL,
  dim_key TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tier, dimension, bucket_ts, metric, dim_key)
);`,
  },
];

export const analyticsInsightsServerPlugin = defineServerPlugin({
  id: "analytics-insights",
  name: "Analytics Insights",
  description: "Time-series stacked charts for visits and comments with tiered auto-compaction",
  defaultEnabled: true,
  ownedTables: ["analytics_buckets"],
  migrations: ANALYTICS_INSIGHTS_MIGRATIONS,
  inject: { required: ["router", "cron"], optional: ["analytics"] },
  apply(ctx) {
    const router = ctx.require("router");
    const cron = ctx.require("cron");

    ctx.onDispose(
      router.lazy("/v1/plugins/analytics-insights", () =>
        import("./routes.ts").then((m) => m.createAnalyticsInsightsRoutes()),
      ),
    );

    ctx.onDispose(
      cron.register("analytics-insights:compact", async ({ db }) => {
        const { compactAnalyticsBuckets } = await import("@openrin/server/analytics-insights-core");
        await compactAnalyticsBuckets(db as unknown as D1Database).catch(() => {});
      }),
    );
  },
});

export default analyticsInsightsServerPlugin;
