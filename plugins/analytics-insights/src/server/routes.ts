import { AnalyticsTimeseriesQuerySchema } from "@openrin/blog-core/contracts";
import { v } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import type { ServerEnv } from "@openrin/server";
import { requirePermission } from "@openrin/server/auth";
import { cacheScopeMiddleware } from "@openrin/server/cache-scope";
import { validationErrorResponse } from "@openrin/server/errors";
import { compactAnalyticsBuckets } from "../core/compactor.ts";
import { readBucketStorageStats } from "../core/compactor-stats.ts";
import { queryAnalyticsTimeseries } from "./query.ts";

export function createAnalyticsInsightsRoutes() {
  const app = new Router<ServerEnv>();
  app.use("*", cacheScopeMiddleware("none"));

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

    const rawDb = c.get("rawDb");
    const data = await queryAnalyticsTimeseries(rawDb, parsed.output);

    return c.json(data);
  });

  app.get("/storage", requirePermission("analytics:view"), async (c) => {
    const rawDb = c.get("rawDb");
    const storage = await readBucketStorageStats(rawDb);
    return c.json(storage);
  });

  app.post("/compact", requirePermission("site:manage"), async (c) => {
    const rawDb = c.get("rawDb");
    const result = await compactAnalyticsBuckets(rawDb);
    return c.json(result);
  });

  return app;
}
