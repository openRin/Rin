import "@openrin/blog-core/events";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import type { RinEnv } from "@openrin/server";
import { createInsightsVisitSink, recordAnalyticsEvent } from "./core/collector.ts";
import { METRIC } from "./core/constants.ts";
import { ANALYTICS_INSIGHTS_MIGRATIONS } from "./migrations.ts";

export { ANALYTICS_INSIGHTS_MIGRATIONS };

export const analyticsInsightsServerPlugin = defineServerPlugin({
  id: "analytics-insights",
  name: "Analytics Insights",
  description: "Time-series stacked charts for visits and comments with tiered auto-compaction",
  defaultEnabled: true,
  ownedTables: ["analytics_buckets", "analytics_events", "analytics_dict", "analytics_rollups"],
  migrations: ANALYTICS_INSIGHTS_MIGRATIONS,
  inject: { required: ["router", "cron"], optional: ["analytics", "queue", "cache"] },
  apply(ctx) {
    const router = ctx.require("router");
    const cron = ctx.require("cron");
    ctx.onDispose(
      ctx.provide("analytics-insights-sink" as never, createInsightsVisitSink() as never),
    );

    ctx.onDispose(
      router.lazy("/v1/plugins/analytics-insights", () =>
        import("./server/routes.ts").then((m) => m.createAnalyticsInsightsRoutes()),
      ),
    );

    ctx.onDispose(
      cron.register("analytics-insights:compact", async ({ db, env }) => {
        const { compactAnalyticsBuckets } = await import("./core/compactor.ts");
        await compactAnalyticsBuckets(db as unknown as D1Database, {
          env: env as unknown as RinEnv,
        }).catch((err) => {
          console.warn("[analytics-insights] Compaction failed:", err);
        });
      }),
    );

    ctx.inject(["cache"], (cacheCtx) => {
      const cache = cacheCtx.require("cache");
      if (cache.registerTableProvenance) {
        cacheCtx.onDispose(
          cache.registerTableProvenance({
            tablePrefix: "analytics_",
            ignore: true,
            privateFallback: true,
          }),
        );
      }
      if (cache.registerSettingProvenance) {
        cacheCtx.onDispose(
          cache.registerSettingProvenance({
            keyPrefix: "analytics.",
            privateFallback: true,
          }),
        );
      }
    });

    ctx.inject(["queue"], (qCtx) => {
      const queue = qCtx.require("queue");
      qCtx.onDispose(
        queue.register(
          "analytics-insights:compact",
          async (_data, jobCtx) => {
            const { maybeRunOpportunisticCompaction } = await import("./core/compactor.ts");
            await maybeRunOpportunisticCompaction(jobCtx.db as unknown as D1Database, undefined, {
              bypassIsolateGate: true,
              env: jobCtx.env as unknown as RinEnv,
            });
          },
          {
            pluginId: "analytics-insights",
            title: "Compact analytics rollups",
            permission: "site:manage",
            retryable: true,
            silent: true,
          },
        ),
      );
    });

    ctx.on("comment:after-create", async (payload) => {
      if (!payload.db || !payload.pagePath) return;
      await recordAnalyticsEvent(
        payload.db as unknown as D1Database,
        {
          metric: METRIC.COMMENT,
          pagePath: payload.pagePath,
          ip: payload.ip ?? "anon",
          region: payload.region || "unknown",
          referer: payload.referer,
          siteOrigin: payload.siteOrigin,
          entryId: payload.entryId,
        },
        payload.env as never,
      ).catch((err) => {
        console.warn("[analytics-insights] Failed to record comment event:", err);
      });
    });
  },
});

export default analyticsInsightsServerPlugin;
