import { AnalyticsTimeseriesQuerySchema } from "@openrin/blog-core/contracts";
import { v } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import type { ServerEnv } from "@openrin/server";
import { requirePermission } from "@openrin/server/auth";
import { skipD1Bookmark } from "@openrin/server/d1-session";
import { validationErrorResponse } from "@openrin/server/errors";
import { compactAnalyticsBuckets, enqueueOpportunisticCompaction } from "../core/compactor.ts";
import { readBucketStorageStats } from "../core/compactor-stats.ts";
import { queryAnalyticsTimeseries } from "./query.ts";

export function createAnalyticsInsightsRoutes() {
  const app = new Router<ServerEnv>();
  app.get("/timeseries", requirePermission("analytics:view"), async (c) => {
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

    enqueueOpportunisticCompaction(c.env);
    const data = await queryAnalyticsTimeseries(c.get("rawDb"), parsed.output);
    return c.json(data);
  });

  app.get("/storage", requirePermission("analytics:view"), async (c) => {
    enqueueOpportunisticCompaction(c.env);
    const storage = await readBucketStorageStats(c.get("rawDb"));
    c.header("Cache-Control", "no-store");
    return c.json(storage);
  });

  app.post("/compact", requirePermission("site:manage"), async (c) => {
    skipD1Bookmark(c);
    const result = await compactAnalyticsBuckets(c.get("rawDb"));
    c.header("Cache-Control", "no-store");
    return c.json(result);
  });

  return app;
}
