import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { BUNDLED_MIGRATIONS } from "@openrin/db/migrations";
import type { RinEnv } from "@openrin/server";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import { recordAnalyticsEvent } from "../core/collector.ts";
import { compactAnalyticsBuckets } from "../core/compactor.ts";
import { METRIC } from "../core/constants.ts";
import { ANALYTICS_RECENT_KEY, ANALYTICS_SPOOL_PREFIX } from "../core/spool.ts";
import { ANALYTICS_INSIGHTS_MIGRATIONS } from "../migrations.ts";
import { queryAnalyticsTimeseries } from "../server/query.ts";
import { queryRecentAnalyticsEvents } from "../server/recent.ts";

function createMemoryR2() {
  const store = new Map<string, string>();
  const deletes: string[] = [];
  const puts: string[] = [];

  const toText = async (value: unknown): Promise<string> => {
    if (typeof value === "string") return value;
    if (value instanceof Uint8Array) return new TextDecoder().decode(value);
    if (value instanceof ArrayBuffer) return new TextDecoder().decode(new Uint8Array(value));
    return String(value ?? "");
  };

  const bucket = {
    async get(key: string) {
      const val = store.get(key);
      if (val === undefined) return null;
      return {
        key,
        size: val.length,
        async text() {
          return val;
        },
        async json<T>() {
          return JSON.parse(val) as T;
        },
      };
    },
    async put(key: string, value: unknown) {
      puts.push(key);
      store.set(key, await toText(value));
      return { key };
    },
    async delete(keys: string | string[]) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) {
        deletes.push(k);
        store.delete(k);
      }
    },
    async list(options?: R2ListOptions) {
      const prefix = options?.prefix ?? "";
      const limit = options?.limit ?? 1000;
      const objects = [...store.entries()]
        .filter(([k]) => k.startsWith(prefix))
        .sort(([a], [b]) => a.localeCompare(b))
        .slice(0, limit)
        .map(([key, val]) => ({ key, size: val.length }));
      return { objects, truncated: false, delimitedPrefixes: [] };
    },
  } as unknown as R2Bucket;

  return { bucket, store, deletes, puts };
}

function setupDb() {
  const sqlite = new Database(":memory:");
  for (const mig of BUNDLED_MIGRATIONS) sqlite.exec(mig.sql);
  for (const mig of ANALYTICS_INSIGHTS_MIGRATIONS) sqlite.exec(mig.sql);
  return { sqlite, db: createSqliteD1Mock(sqlite) as unknown as D1Database };
}

describe("analytics-insights R2 spool", () => {
  test("spools events to R2 with zero D1 writes, merges uncompacted reads without double-counting after compaction", async () => {
    const { sqlite, db } = setupDb();
    const { bucket, store, deletes } = createMemoryR2();
    const env = {
      DB: db,
      SITE_BUCKET: bucket,
      SITE_ORIGIN: "https://blog.example",
    } as unknown as RinEnv;
    const nowSec = Math.floor(Date.UTC(2026, 11, 22, 10, 0, 0) / 1000);

    try {
      await recordAnalyticsEvent(
        db,
        {
          metric: METRIC.VISIT,
          pagePath: "/post/hello",
          ip: "198.51.100.10",
          region: "US",
          referer: "https://search.example/result",
          nowSec: nowSec - 60,
        },
        env,
      );
      await recordAnalyticsEvent(
        db,
        {
          metric: METRIC.COMMENT,
          pagePath: "/post/hello",
          ip: "198.51.100.11",
          region: "JP",
          referer: "",
          nowSec: nowSec - 30,
        },
        env,
      );

      // Zero D1 raw table rows written when R2 spool is active.
      const d1CountBefore = (
        sqlite.query("SELECT COUNT(*) AS c FROM analytics_events").get() as { c: number }
      ).c;
      expect(d1CountBefore).toBe(0);
      expect([...store.keys()].filter((k) => k.startsWith(ANALYTICS_SPOOL_PREFIX))).toHaveLength(2);

      // Before compaction: timeseries and recent both reflect uncompacted R2 spool events.
      const tsBefore = await queryAnalyticsTimeseries(db, {
        startAt: nowSec - 3600,
        endAt: nowSec + 300,
        granularity: "5m",
        groupBy: "region",
        nowSec,
        env,
      });
      expect(tsBefore.visits.total).toBe(1);
      expect(tsBefore.comments.total).toBe(1);

      const recentBefore = await queryRecentAnalyticsEvents(db, {
        limit: 10,
        metric: "all",
        search: "US",
        siteOrigin: "https://blog.example",
        env,
      });
      expect(recentBefore.items).toHaveLength(1);
      expect(recentBefore.items[0]?.region).toBe("US");
      expect(recentBefore.totalBuffered).toBe(2);
      expect(recentBefore.nextCursor).toBeNull();

      // Compact: folds spool into analytics_rollups, writes ring buffer, deletes spool objects.
      await compactAnalyticsBuckets(db, { nowSec, env });
      expect([...store.keys()].filter((k) => k.startsWith(ANALYTICS_SPOOL_PREFIX))).toHaveLength(0);
      expect(store.has(ANALYTICS_RECENT_KEY)).toBe(true);
      expect(deletes.filter((k) => k.startsWith(ANALYTICS_SPOOL_PREFIX))).toHaveLength(2);

      // After compaction: timeseries reads rollups only (no double-count from ring buffer).
      const tsAfter = await queryAnalyticsTimeseries(db, {
        startAt: nowSec - 3600,
        endAt: nowSec + 300,
        granularity: "5m",
        groupBy: "region",
        nowSec,
        env,
      });
      expect(tsAfter.visits.total).toBe(1);
      expect(tsAfter.comments.total).toBe(1);

      // Recent still displays compacted events from the R2 ring buffer.
      const recentAfter = await queryRecentAnalyticsEvents(db, {
        limit: 10,
        metric: "visit",
        siteOrigin: "https://blog.example",
        env,
      });
      expect(recentAfter.items).toHaveLength(1);
      expect(recentAfter.items[0]?.metric).toBe("visit");
      expect(recentAfter.items[0]?.path).toBe("/post/hello");
      expect(recentAfter.totalBuffered).toBe(2);
    } finally {
      sqlite.close();
    }
  });

  test("coalesces concurrent in-flight writes into fewer R2 puts without waitUntil", async () => {
    const { db } = setupDb();
    let releaseFirstPut!: () => void;
    const firstPutGate = new Promise<void>((resolve) => {
      releaseFirstPut = resolve;
    });
    const puts: Array<{ key: string; lines: number }> = [];
    let putCount = 0;

    const bucket = {
      async put(key: string, value: unknown) {
        putCount += 1;
        if (putCount === 1) await firstPutGate;
        const text = String(value);
        puts.push({ key, lines: text.trim().split("\n").length });
        return { key };
      },
      async get() {
        return null;
      },
      async delete() {},
      async list() {
        return { objects: [], truncated: false, delimitedPrefixes: [] };
      },
    } as unknown as R2Bucket;

    const env = {
      DB: db,
      SITE_BUCKET: bucket,
      SITE_ORIGIN: "https://blog.example",
    } as unknown as RinEnv;
    const nowSec = Math.floor(Date.now() / 1000);

    const p1 = recordAnalyticsEvent(
      db,
      { metric: METRIC.VISIT, pagePath: "/p/1", ip: "198.51.100.1", region: "US", nowSec },
      env,
    );
    const p2 = recordAnalyticsEvent(
      db,
      { metric: METRIC.VISIT, pagePath: "/p/2", ip: "198.51.100.2", region: "US", nowSec },
      env,
    );
    const p3 = recordAnalyticsEvent(
      db,
      { metric: METRIC.VISIT, pagePath: "/p/3", ip: "198.51.100.3", region: "US", nowSec },
      env,
    );
    const p4 = recordAnalyticsEvent(
      db,
      { metric: METRIC.VISIT, pagePath: "/p/4", ip: "198.51.100.4", region: "US", nowSec },
      env,
    );

    releaseFirstPut();
    await Promise.all([p1, p2, p3, p4]);

    // 4 concurrent writes coalesce into 2 puts (1 leader + 1 batched follower put of 3 events).
    expect(puts).toHaveLength(2);
    expect(puts.reduce((sum, p) => sum + p.lines, 0)).toBe(4);
    expect(puts[0]?.lines).toBe(1);
    expect(puts[1]?.lines).toBe(3);
  });

  test("falls back to D1 analytics_events when no R2 bucket is bound", async () => {
    const { sqlite, db } = setupDb();
    try {
      await recordAnalyticsEvent(
        db,
        {
          metric: METRIC.VISIT,
          pagePath: "/",
          ip: "203.0.113.5",
          region: "CN",
          nowSec: Math.floor(Date.now() / 1000),
        },
        { DB: db } as unknown as RinEnv,
      );
      const count = (
        sqlite.query("SELECT COUNT(*) AS c FROM analytics_events").get() as { c: number }
      ).c;
      expect(count).toBe(1);
    } finally {
      sqlite.close();
    }
  });
});
