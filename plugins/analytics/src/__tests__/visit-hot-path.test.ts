import { describe, expect, test } from "bun:test";
import { Router } from "@openrin/contracts/router";
import type { ServerEnv } from "@openrin/server";
import { handleAppError } from "@openrin/server/errors";
import { serverTimingMiddleware } from "@openrin/server/timing";
import { createAnalyticsInsightsRoutes } from "../../../analytics-insights/src/server/routes.ts";
import { createAdminAnalyticsRoutes } from "../server/routes.ts";
import { createPublicAnalyticsRoutes } from "../server/routes-public.ts";

describe("analytics visit hot-path optimizations", () => {
  test("reuses pluginHost warm snapshot and omits hll_data UPDATE when unchanged", async () => {
    const executedSql: string[] = [];
    let currentHll = "";
    let currentPv = 0;

    const makeStmt = (sql: string) => {
      let args: unknown[] = [];
      return {
        _sql: sql,
        _args: () => args,
        bind(...values: unknown[]) {
          args = values;
          return this;
        },
        async first() {
          executedSql.push(sql);
          if (sql.includes("FROM entries")) {
            return {
              status: "published",
              slug: "hello",
              type: "post",
              pv: currentPv || null,
              hll_data: currentHll || null,
            };
          }
          return null;
        },
        async run() {
          executedSql.push(sql);
          if (sql.includes("INSERT INTO entry_stats")) {
            currentPv = Number(args[1]);
            currentHll = String(args[2]);
          } else if (sql.includes("UPDATE entry_stats")) {
            currentPv += 1;
          }
          return { success: true };
        },
        async all() {
          executedSql.push(sql);
          return { results: [] };
        },
      };
    };

    const mockDb = {
      prepare: (sql: string) => makeStmt(sql),
      batch: async (stmts: Array<{ _sql: string }>) =>
        stmts.map((stmt) => {
          executedSql.push(stmt._sql);
          return { results: [] };
        }),
    } as unknown as D1Database;

    const app = new Router<ServerEnv>();
    app.use("*", serverTimingMiddleware);
    app.use("*", async (c, next) => {
      c.set(
        "pluginHost" as never,
        {
          getSnapshot: async () => ({ states: { analytics: true } }),
        } as never,
      );
      await next();
    });
    app.route("/api/v1/analytics", createPublicAnalyticsRoutes());

    const env = { DB: mockDb } as never;
    const execCtx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
    const makeReq = () =>
      new Request("https://blog.example/api/v1/analytics/visit", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "CF-Connecting-IP": "203.0.113.10",
          "User-Agent": "TestBrowser/1.0",
        },
        body: JSON.stringify({ entryId: 1 }),
      });

    // First visit: uses warm pluginHost snapshot (0 site_settings queries) and inserts hll_data
    const res1 = await app.fetch(makeReq(), env, execCtx);
    expect(res1.status).toBe(200);
    expect(executedSql.filter((q) => q.includes("FROM site_settings"))).toHaveLength(0);
    expect(executedSql.some((q) => q.includes("INSERT INTO entry_stats"))).toBe(true);

    executedSql.length = 0;

    // Second visit from same visitor: skips site_settings and omits hll_data column in UPDATE
    const res2 = await app.fetch(makeReq(), env, execCtx);
    expect(res2.status).toBe(200);
    const body2 = (await res2.json()) as { pv: number; uv: number };
    expect(body2.pv).toBe(2);
    expect(executedSql.filter((q) => q.includes("FROM site_settings"))).toHaveLength(0);
    const updateSql = executedSql.find((q) => q.includes("UPDATE entry_stats"));
    expect(updateSql).toBeDefined();
    expect(updateSql!).not.toContain("hll_data");
  });

  test("GET /stats/:entryId fallback forwards RIN_FORCE_PLUGINS", async () => {
    const mockDb = {
      prepare: (sql: string) => ({
        _sql: sql,
        bind() {
          return this;
        },
        async first() {
          return null;
        },
      }),
      batch: async (stmts: Array<{ _sql: string }>) =>
        stmts.map((s) =>
          s._sql.includes("FROM site_settings")
            ? { results: [{ value_json: JSON.stringify({ analytics: false }) }] }
            : { results: [{ id: 1, pv: 7, hll_data: "" }] },
        ),
    } as unknown as D1Database;

    const app = new Router<ServerEnv>();
    app.onError(handleAppError);
    app.use("*", serverTimingMiddleware);
    app.use("*", async (c, next) => {
      c.set("db" as never, mockDb as never);
      c.set("rawDb" as never, mockDb as never);
      await next();
    });
    app.route("/api/v1/analytics", createPublicAnalyticsRoutes());
    const execCtx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;

    const blockedRes = await app.fetch(
      new Request("https://blog.example/api/v1/analytics/stats/1"),
      { DB: mockDb } as never,
      execCtx,
    );
    expect(blockedRes.status).toBe(403);

    const forcedRes = await app.fetch(
      new Request("https://blog.example/api/v1/analytics/stats/1"),
      { DB: mockDb, RIN_FORCE_PLUGINS: "analytics" } as never,
      execCtx,
    );
    expect(forcedRes.status).toBe(200);
    expect(((await forcedRes.json()) as { pv: number }).pv).toBe(7);
  });

  test("analytics routes enforce analytics:view (author allowed) while compact requires site:manage", async () => {
    const mockDb = {
      prepare: () => ({
        bind() {
          return this;
        },
        async all() {
          return { results: [] };
        },
        async first() {
          return null;
        },
      }),
      batch: async (stmts: unknown[]) => stmts.map(() => ({ results: [] })),
    } as unknown as D1Database;

    const buildApp = (role: "admin" | "author" | "member") => {
      const app = new Router<ServerEnv>();
      app.onError(handleAppError);
      app.use("*", async (c, next) => {
        c.set("db" as never, mockDb as never);
        c.set("rawDb" as never, mockDb as never);
        c.set("user" as never, { id: 2, role, status: "active" } as never);
        await next();
      });
      app.route("/v1/admin/analytics", createAdminAnalyticsRoutes());
      app.route("/v1/plugins/analytics-insights", createAnalyticsInsightsRoutes());
      return app;
    };
    const env = { DB: mockDb } as never;
    const execCtx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;

    const authorApp = buildApp("author");
    expect(
      (
        await authorApp.fetch(
          new Request("https://blog.example/v1/admin/analytics/overview"),
          env,
          execCtx,
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await authorApp.fetch(
          new Request("https://blog.example/v1/plugins/analytics-insights/storage"),
          env,
          execCtx,
        )
      ).status,
    ).toBe(200);
    const compactRes = await authorApp.fetch(
      new Request("https://blog.example/v1/plugins/analytics-insights/compact", {
        method: "POST",
      }),
      env,
      execCtx,
    );
    expect(compactRes.status).toBe(403);

    const adminApp = buildApp("admin");
    const adminCompactRes = await adminApp.fetch(
      new Request("https://blog.example/v1/plugins/analytics-insights/compact", {
        method: "POST",
      }),
      env,
      execCtx,
    );
    expect(adminCompactRes.status).toBe(200);
    expect(adminCompactRes.headers.get("Cache-Control")).toBe("no-store");

    const storageRes = await authorApp.fetch(
      new Request("https://blog.example/v1/plugins/analytics-insights/storage"),
      env,
      execCtx,
    );
    expect(storageRes.status).toBe(200);
    expect(storageRes.headers.get("Cache-Control")).toBe("no-store");

    const recentAuthorRes = await authorApp.fetch(
      new Request("https://blog.example/v1/plugins/analytics-insights/recent"),
      env,
      execCtx,
    );
    expect(recentAuthorRes.status).toBe(200);
    expect(recentAuthorRes.headers.get("Cache-Control")).toBe("no-store");

    const memberApp = buildApp("member");
    expect(
      (
        await memberApp.fetch(
          new Request("https://blog.example/v1/plugins/analytics-insights/recent"),
          env,
          execCtx,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await memberApp.fetch(
          new Request("https://blog.example/v1/admin/analytics/overview"),
          env,
          execCtx,
        )
      ).status,
    ).toBe(403);
  });

  test("POST /visit degrades gracefully when D1 returns write quota or readonly error", async () => {
    const quotaError = new Error("D1_ERROR: daily row write limit exceeded");
    const mockDb = {
      prepare: (sql: string) => ({
        _sql: sql,
        bind() {
          return this;
        },
        async first() {
          if (sql.includes("FROM entries")) {
            return {
              status: "published",
              slug: "hello",
              type: "post",
              pv: 42,
              hll_data: null,
            };
          }
          return null;
        },
        async run() {
          throw quotaError;
        },
        async all() {
          return { results: [] };
        },
      }),
      batch: async () => {
        throw quotaError;
      },
    } as unknown as D1Database;

    const fakeSink = {
      isEnabledFromSettingsJson: () => true,
      normalizeRegionKey: () => "US",
      prepareVisitStatement: (db: D1Database) =>
        db.prepare("INSERT INTO analytics_events VALUES (1)"),
      recordVisit: async () => {
        throw quotaError;
      },
    };

    const app = new Router<ServerEnv>();
    app.onError(handleAppError);
    app.use("*", serverTimingMiddleware);
    app.use("*", async (c, next) => {
      c.set("db" as never, mockDb as never);
      c.set("rawDb" as never, mockDb as never);
      c.set(
        "pluginHost" as never,
        {
          getSnapshot: async () => ({
            states: { analytics: true, "analytics-insights": true },
          }),
        } as never,
      );
      await next();
    });
    app.route(
      "/api/v1/analytics",
      createPublicAnalyticsRoutes(() => fakeSink),
    );
    const execCtx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
    const env = { DB: mockDb } as never;

    // Page-visit branch (no entryId)
    const pageRes = await app.fetch(
      new Request("https://blog.example/api/v1/analytics/visit", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "CF-Connecting-IP": "198.51.100.1",
        },
        body: JSON.stringify({ path: "/" }),
      }),
      env,
      execCtx,
    );
    expect(pageRes.status).toBe(200);
    expect(pageRes.headers.get("X-Rin-Degraded")).toBe("d1-write-quota");
    expect((await pageRes.json()) as { ok: boolean; degraded?: boolean }).toEqual({
      ok: true,
      degraded: true,
    });

    // Entry-visit branch (with entryId)
    const entryRes = await app.fetch(
      new Request("https://blog.example/api/v1/analytics/visit", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "CF-Connecting-IP": "198.51.100.2",
        },
        body: JSON.stringify({ entryId: 1 }),
      }),
      env,
      execCtx,
    );
    expect(entryRes.status).toBe(200);
    expect(entryRes.headers.get("X-Rin-Degraded")).toBe("d1-write-quota");
    expect(
      (await entryRes.json()) as { entryId: number; pv: number; uv: number; degraded?: boolean },
    ).toEqual({
      entryId: 1,
      pv: 42,
      uv: 0,
      degraded: true,
    });
  });

  test("POST /visit with R2 spool sink writes only entry_stats in D1 and zero analytics_events", async () => {
    const executedSql: string[] = [];
    let recordedViaSink = 0;

    const mockDb = {
      prepare: (sql: string) => ({
        _sql: sql,
        bind() {
          return this;
        },
        async first() {
          if (sql.includes("FROM entries")) {
            return {
              status: "published",
              slug: "hello",
              type: "post",
              pv: 10,
              hll_data: null,
            };
          }
          return null;
        },
        async run() {
          executedSql.push(sql);
          return { success: true };
        },
        async all() {
          return { results: [] };
        },
      }),
      batch: async (stmts: Array<{ _sql: string }>) => {
        for (const s of stmts) executedSql.push(s._sql);
        return stmts.map(() => ({ results: [] }));
      },
    } as unknown as D1Database;

    const r2SpoolSink = {
      isEnabledFromSettingsJson: () => true,
      normalizeRegionKey: () => "US",
      usesR2Spool: () => true,
      prepareVisitStatement: () => {
        throw new Error("prepareVisitStatement must not be called when R2 spool is active");
      },
      recordVisit: async () => {
        recordedViaSink += 1;
      },
    };

    const app = new Router<ServerEnv>();
    app.onError(handleAppError);
    app.use("*", serverTimingMiddleware);
    app.use("*", async (c, next) => {
      c.set("db" as never, mockDb as never);
      c.set("rawDb" as never, mockDb as never);
      c.set(
        "pluginHost" as never,
        {
          getSnapshot: async () => ({
            states: { analytics: true, "analytics-insights": true },
          }),
        } as never,
      );
      await next();
    });
    app.route(
      "/api/v1/analytics",
      createPublicAnalyticsRoutes(() => r2SpoolSink),
    );
    const execCtx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
    const res = await app.fetch(
      new Request("https://blog.example/api/v1/analytics/visit", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "CF-Connecting-IP": "198.51.100.77",
        },
        body: JSON.stringify({ entryId: 1 }),
      }),
      { DB: mockDb } as never,
      execCtx,
    );
    expect(res.status).toBe(200);
    expect(recordedViaSink).toBe(1);
    expect(executedSql.some((s) => s.includes("entry_stats"))).toBe(true);
    expect(executedSql.some((s) => s.includes("analytics_events"))).toBe(false);
  });
});
