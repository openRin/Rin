import {
  AnalyticsRecentEventsQuerySchema,
  AnalyticsTimeseriesQuerySchema,
} from "@openrin/blog-core/contracts";
import { v } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import type { ServerEnv } from "@openrin/server";
import { requirePermission } from "@openrin/server/auth";
import { skipD1Bookmark } from "@openrin/server/d1-session";
import { validationErrorResponse } from "@openrin/server/errors";
import { compactAnalyticsBuckets, enqueueOpportunisticCompaction } from "../core/compactor.ts";
import { readBucketStorageStats } from "../core/compactor-stats.ts";
import { queryAnalyticsTimeseries } from "./query.ts";
import { queryRecentAnalyticsEvents } from "./recent.ts";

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
    const data = await queryAnalyticsTimeseries(c.get("rawDb"), {
      ...parsed.output,
      env: c.env,
    });
    return c.json(data);
  });

  app.get("/recent", requirePermission("analytics:view"), async (c) => {
    const rawQuery = {
      limit: c.req.query("limit") ?? "50",
      beforeId: c.req.query("beforeId") || undefined,
      metric: c.req.query("metric") ?? "all",
      search: c.req.query("search") ?? "",
    };
    const parsed = v.safeParse(AnalyticsRecentEventsQuerySchema, rawQuery);
    if (!parsed.success) {
      return validationErrorResponse(c, "analytics.invalidTimeRange", parsed.issues);
    }
    enqueueOpportunisticCompaction(c.env);
    const result = await queryRecentAnalyticsEvents(c.get("rawDb"), {
      ...parsed.output,
      siteOrigin: c.env.SITE_ORIGIN || new URL(c.req.url).origin,
      env: c.env,
    });
    c.header("Cache-Control", "no-store");
    return c.json(result);
  });

  app.get("/storage", requirePermission("analytics:view"), async (c) => {
    enqueueOpportunisticCompaction(c.env);
    const storage = await readBucketStorageStats(c.get("rawDb"));
    c.header("Cache-Control", "no-store");
    return c.json(storage);
  });

  app.post("/compact", requirePermission("site:manage"), async (c) => {
    skipD1Bookmark(c);
    const result = await compactAnalyticsBuckets(c.get("rawDb"), { env: c.env });
    c.header("Cache-Control", "no-store");
    return c.json(result);
  });

  return app;
}
