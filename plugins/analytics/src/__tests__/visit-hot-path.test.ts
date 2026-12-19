import { describe, expect, test } from "bun:test";
import { Router } from "@openrin/contracts/router";
import type { ServerEnv } from "@openrin/server";
import { serverTimingMiddleware } from "@openrin/server/timing";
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
});
