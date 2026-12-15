import { AnalyticsTimeseriesQuerySchema, v } from "@openrin/contracts";
import type { ServerEnv } from "../../env.ts";
import { validationErrorResponse } from "../../errors.ts";
import { requirePermission } from "../../middleware/auth.ts";
import { requireFeature } from "../../middleware/feature.ts";
import { Router } from "../../router.ts";
import {
  compactAnalyticsBuckets,
  maybeRunOpportunisticCompaction,
  readBucketStorageStats,
} from "./compactor.ts";
import { queryAnalyticsTimeseries } from "./query.ts";

export function createAnalyticsInsightsRoutes() {
  const app = new Router<ServerEnv>();
  app.use("*", requirePermission("site:manage"));
  app.use("*", requireFeature("analytics-insights"));

  app.get("/timeseries", async (c) => {
    const rawQuery = {
      startAt: c.req.query("startAt"),
      endAt: c.req.query("endAt"),
      granularity: c.req.query("granularity") ?? "auto",
      groupBy: c.req.query("groupBy") ?? "metric",
    };

    const parsed = v.safeParse(AnalyticsTimeseriesQuerySchema, rawQuery);
    if (!parsed.success) {
      return validationErrorResponse(c, "analytics.invalidTimeRange", parsed.issues);
    }

    const rawDb = c.get("rawDb");
    const data = await queryAnalyticsTimeseries(rawDb, parsed.output);

    try {
      const ctx = c.executionCtx;
      if (ctx && typeof ctx.waitUntil === "function") {
        ctx.waitUntil(maybeRunOpportunisticCompaction(rawDb));
      }
    } catch {
      // Ignore outside Worker ExecutionContext
    }

    return c.json(data);
  });

  app.get("/storage", async (c) => {
    const rawDb = c.get("rawDb");
    const storage = await readBucketStorageStats(rawDb);
    return c.json(storage);
  });

  app.post("/compact", async (c) => {
    const rawDb = c.get("rawDb");
    const result = await compactAnalyticsBuckets(rawDb, { force: true });
    return c.json(result);
  });

  return app;
}
