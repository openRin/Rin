import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import { METRIC, recordAnalyticsEvent } from "../core/index.ts";
import { queryAnalyticsTimeseries } from "../server/query.ts";

function createTestDb() {
  const sqlite = new Database(":memory:");
  for (const file of [
    "../../../../migrations/0000_init.sql",
    "../../../../migrations/0003_analytics_timeseries.sql",
    "../../../../migrations/0006_plugin_storage.sql",
    "../../../../migrations/0016_analytics_compact_storage.sql",
  ]) {
    sqlite.exec(readFileSync(resolve(import.meta.dir, file), "utf8"));
  }
  return { sqlite, d1: createSqliteD1Mock(sqlite) };
}

/**
 * Wraps a D1 mock so JS numeric bind parameters are coerced through SQLite
 * REAL (`CAST(? AS REAL)` equivalent via float strings/expressions), simulating
 * Cloudflare D1's HTTP/RPC wire format where all JS `number` bindings arrive as
 * SQLite REAL values.
 */
function createFloatBindingD1Proxy(sqlite: Database): D1Database {
  const base = createSqliteD1Mock(sqlite);
  return {
    prepare(query: string) {
      let boundArgs: unknown[] = [];
      const stmt = {
        bind(...args: unknown[]) {
          boundArgs = args;
          return stmt;
        },
        all: async <T = Record<string, unknown>>() => {
          // Force SQLite to see every numeric bind parameter as REAL (e.g. 3600.0)
          // by rewriting numeric values in SQLite via a float-typed statement wrapper.
          const realSql = query.replace(/\?/g, (match, offset: number) => {
            const paramIdx = query.slice(0, offset).split("?").length - 1;
            const val = boundArgs[paramIdx];
            return typeof val === "number" ? "CAST(? AS REAL)" : match;
          });
          return base
            .prepare(realSql)
            .bind(...boundArgs)
            .all<T>();
        },
        first: async <T = Record<string, unknown>>() =>
          base
            .prepare(query)
            .bind(...boundArgs)
            .first<T>(),
        run: async () =>
          base
            .prepare(query)
            .bind(...boundArgs)
            .run(),
        raw: async <T = unknown[]>() =>
          base
            .prepare(query)
            .bind(...boundArgs)
            .raw<T>(),
      };
      return stmt as unknown as D1PreparedStatement;
    },
    async batch<T = unknown>(statements: D1PreparedStatement[]) {
      const results: D1Result<T>[] = [];
      for (const s of statements) {
        results.push(await s.all<T>());
      }
      return results;
    },
    async exec(query: string) {
      return base.exec(query);
    },
    async dump() {
      return base.dump();
    },
  } as unknown as D1Database;
}

describe("analytics-insights D1 REAL float-division regression", () => {
  test("aggregates 5m buckets at non-hour offsets (:30 and :05) into 24h hourly slots even with REAL bindings", async () => {
    const { sqlite, d1 } = createTestDb();
    const hour19 = 1_765_825_200; // 19:00:00 UTC (divisible by 3600)
    const at1930 = hour19 + 1800; // 19:30:00 UTC
    const at2005 = hour19 + 3600 + 300; // 20:05:00 UTC
    const nowSec = at2005 + 300; // 20:10:00 UTC

    await recordAnalyticsEvent(d1, {
      metric: METRIC.VISIT,
      pagePath: "/post/hello",
      ip: "203.0.113.10",
      region: "CN",
      nowSec: at1930,
    });
    await recordAnalyticsEvent(d1, {
      metric: METRIC.VISIT,
      pagePath: "/post/hello",
      ip: "203.0.113.11",
      region: "US",
      nowSec: at2005,
    });

    const floatD1 = createFloatBindingD1Proxy(sqlite);

    // 1h range (5m buckets)
    const oneHour = await queryAnalyticsTimeseries(floatD1, {
      startAt: nowSec - 3600,
      endAt: nowSec,
      granularity: "auto",
      groupBy: "metric",
      nowSec,
    });
    expect(oneHour.bucketSeconds).toBe(300);
    expect(oneHour.visits.total).toBe(2);

    // 24h range (1h buckets = 3600s): previously returned 0 on Cloudflare D1!
    const twentyFourHours = await queryAnalyticsTimeseries(floatD1, {
      startAt: nowSec - 24 * 3600,
      endAt: nowSec,
      granularity: "auto",
      groupBy: "metric",
      nowSec,
    });
    expect(twentyFourHours.bucketSeconds).toBe(3600);
    expect(twentyFourHours.visits.total).toBe(2);
    const visitsSeries = twentyFourHours.visits.series[0];
    expect(visitsSeries?.total).toBe(2);
    const hour19Idx = twentyFourHours.timestamps.indexOf(hour19);
    const hour20Idx = twentyFourHours.timestamps.indexOf(hour19 + 3600);
    expect(hour19Idx).toBeGreaterThanOrEqual(0);
    expect(hour20Idx).toBeGreaterThanOrEqual(0);
    expect(visitsSeries?.values[hour19Idx]).toBe(1);
    expect(visitsSeries?.values[hour20Idx]).toBe(1);
  });

  test("defensively floors un-floored or float slot_ts rows returned by D1 in buildMetricChart", async () => {
    const hourBase = 1_765_825_200; // divisible by 3600
    const mockDb = {
      prepare() {
        const stmt = {
          bind() {
            return stmt;
          },
        };
        return stmt;
      },
      async batch(statements: D1PreparedStatement[]) {
        void statements;
        return [
          {
            success: true,
            results: [
              // Simulate un-floored/float bucket_ts coming back from SQLite
              { bucket_ts: hourBase + 1800.4, visits: 3, comments: 0 },
              { bucket_ts: hourBase + 300.0, visits: 2, comments: 0 },
            ],
          },
          { success: true, results: [] },
          {
            success: true,
            results: [{ value_json: JSON.stringify({ legacyMigrated: true }) }],
          },
        ];
      },
    } as unknown as D1Database;

    const result = await queryAnalyticsTimeseries(mockDb, {
      startAt: hourBase - 23 * 3600,
      endAt: hourBase + 3600,
      granularity: "auto",
      groupBy: "metric",
      nowSec: hourBase + 3600,
    });

    expect(result.bucketSeconds).toBe(3600);
    expect(result.visits.total).toBe(5);
    const idx = result.timestamps.indexOf(hourBase);
    expect(idx).toBeGreaterThanOrEqual(0);
    expect(result.visits.series[0]?.values[idx]).toBe(5);
  });
});
