import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { BUNDLED_MIGRATIONS } from "@openrin/db/migrations";
import type { RinEnv } from "@openrin/server";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import { recordAnalyticsEvent } from "../core/collector.ts";
import { compactAnalyticsBuckets } from "../core/compactor.ts";
import { readBucketStorageStats, readCompactionState } from "../core/compactor-stats.ts";
import { METRIC } from "../core/constants.ts";
import {
  decodeRecentRingJson,
  RECENT_RING_KV_KEY,
  RECENT_RING_PLUGIN_ID,
} from "../core/recent-ring.ts";
import {
  ANALYTICS_RECENT_KEY,
  ANALYTICS_SPOOL_PREFIX,
  drainSpooledAnalyticsEvents,
  readUncompactedSpooledEvents,
  spoolAnalyticsEventsToR2,
} from "../core/spool.ts";
import { ANALYTICS_INSIGHTS_MIGRATIONS } from "../migrations.ts";
import { queryAnalyticsTimeseries } from "../server/query.ts";
import { queryRecentAnalyticsEvents } from "../server/recent.ts";

function createMemoryR2() {
  const store = new Map<string, string>();
  const deletes: string[] = [];
  const puts: string[] = [];
  const gets: string[] = [];

  const toText = async (value: unknown): Promise<string> => {
    if (typeof value === "string") return value;
    if (value instanceof Uint8Array) return new TextDecoder().decode(value);
    if (value instanceof ArrayBuffer) return new TextDecoder().decode(new Uint8Array(value));
    return String(value ?? "");
  };

  const bucket = {
    async get(key: string) {
      gets.push(key);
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

  return { bucket, store, deletes, puts, gets };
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

      // Compact: folds spool into analytics_rollups, writes compact ring to D1 plugin_kv, deletes spool objects.
      await compactAnalyticsBuckets(db, { nowSec, env });
      expect([...store.keys()].filter((k) => k.startsWith(ANALYTICS_SPOOL_PREFIX))).toHaveLength(0);
      // Never write private recent ring buffer to public R2 SITE_BUCKET.
      expect(store.has(ANALYTICS_RECENT_KEY)).toBe(false);
      expect(deletes.filter((k) => k.startsWith(ANALYTICS_SPOOL_PREFIX))).toHaveLength(2);

      const kvRow = sqlite
        .query("SELECT value_json FROM plugin_kv WHERE plugin_id = ? AND key = ?")
        .get(RECENT_RING_PLUGIN_ID, RECENT_RING_KV_KEY) as { value_json: string } | null;
      expect(kvRow).not.toBeNull();
      expect(decodeRecentRingJson(kvRow?.value_json)).toHaveLength(2);
      expect((await readCompactionState(db)).recentRingMigrated).toBe(true);

      const storageStats = await readBucketStorageStats(db);
      expect(storageStats.estimatedBytes).toBeGreaterThanOrEqual(kvRow!.value_json.length);

      // After compaction: timeseries reads rollups only (no double-count from D1 ring buffer).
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

      // Recent reads compacted events from D1 plugin_kv even when SITE_BUCKET is unbound.
      const recentAfter = await queryRecentAnalyticsEvents(db, {
        limit: 10,
        metric: "visit",
        siteOrigin: "https://blog.example",
      });
      expect(recentAfter.items).toHaveLength(1);
      expect(recentAfter.items[0]?.metric).toBe("visit");
      expect(recentAfter.items[0]?.path).toBe("/post/hello");
      expect(recentAfter.totalBuffered).toBe(2);
    } finally {
      sqlite.close();
    }
  });

  test("migrates legacy R2 _rin_analytics_recent.json once, retries failed delete without duplicates, and skips plugin_kv on empty compactions", async () => {
    const { sqlite, db } = setupDb();
    const { bucket, store, deletes, gets } = createMemoryR2();
    const env = {
      DB: db,
      SITE_BUCKET: bucket,
      SITE_ORIGIN: "https://blog.example",
    } as unknown as RinEnv;
    const nowSec = Math.floor(Date.UTC(2026, 11, 22, 12, 0, 0) / 1000);

    try {
      store.set(
        ANALYTICS_RECENT_KEY,
        JSON.stringify([
          {
            ts: nowSec - 120,
            metric: METRIC.VISIT,
            path: "/post/legacy",
            region: "JP",
            ip: "198.51.100.77",
            referer: "https://example.org",
          },
        ]),
      );

      // Simulate transient delete failure on legacy R2 key during first compaction.
      const origDelete = bucket.delete.bind(bucket);
      let failOnce = true;
      bucket.delete = (async (keys: string | string[]) => {
        if (failOnce && keys === ANALYTICS_RECENT_KEY) {
          failOnce = false;
          throw new Error("transient r2 delete error");
        }
        return origDelete(keys);
      }) as R2Bucket["delete"];

      const warnings: unknown[] = [];
      const origWarn = console.warn;
      console.warn = (...args: unknown[]) => {
        warnings.push(args);
      };
      try {
        await compactAnalyticsBuckets(db, { nowSec, env });
      } finally {
        console.warn = origWarn;
      }
      expect(warnings.length).toBeGreaterThanOrEqual(1);
      expect(store.has(ANALYTICS_RECENT_KEY)).toBe(true);
      expect((await readCompactionState(db)).recentRingMigrated).toBe(false);

      // Second compaction retries delete and deduplicates legacy event in D1 plugin_kv.
      await compactAnalyticsBuckets(db, { nowSec: nowSec + 60, env });
      expect(store.has(ANALYTICS_RECENT_KEY)).toBe(false);
      expect((await readCompactionState(db)).recentRingMigrated).toBe(true);

      const kvRow = sqlite
        .query("SELECT value_json FROM plugin_kv WHERE plugin_id = ? AND key = ?")
        .get(RECENT_RING_PLUGIN_ID, RECENT_RING_KV_KEY) as { value_json: string } | null;
      const events = decodeRecentRingJson(kvRow?.value_json);
      expect(events).toHaveLength(1);
      expect(events[0]?.path).toBe("/post/legacy");

      // Third compaction with no spooled events performs 0 R2 ring reads/deletes and 0 plugin_kv writes.
      const getsBefore = gets.length;
      const deletesBefore = deletes.length;
      let kvWrites = 0;
      const origPrepare = db.prepare.bind(db);
      db.prepare = ((sql: string) => {
        if (/INSERT INTO plugin_kv/i.test(sql)) kvWrites += 1;
        return origPrepare(sql);
      }) as D1Database["prepare"];
      try {
        await compactAnalyticsBuckets(db, { nowSec: nowSec + 120, env });
      } finally {
        db.prepare = origPrepare;
      }
      expect(gets.slice(getsBefore)).not.toContain(ANALYTICS_RECENT_KEY);
      expect(deletes.slice(deletesBefore)).not.toContain(ANALYTICS_RECENT_KEY);
      expect(kvWrites).toBe(0);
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

  test("excludeKeys skips excluded spool keys before calling bucket.get", async () => {
    const { bucket, gets } = createMemoryR2();
    const nowSec = Math.floor(Date.UTC(2026, 11, 22, 10, 0, 0) / 1000);
    const k1 = await spoolAnalyticsEventsToR2(bucket, [
      {
        ts: nowSec - 10,
        metric: METRIC.VISIT,
        path: "/k1",
        region: "US",
        ip: "1.1.1.1",
        referer: "",
      },
    ]);
    const k2 = await spoolAnalyticsEventsToR2(bucket, [
      {
        ts: nowSec - 5,
        metric: METRIC.VISIT,
        path: "/k2",
        region: "JP",
        ip: "2.2.2.2",
        referer: "",
      },
    ]);
    const exclude = new Set([k1!]);

    gets.length = 0;
    const drained = await drainSpooledAnalyticsEvents(bucket, 50, exclude);
    expect(drained.keys).toEqual([k2!]);
    expect(drained.events.map((e) => e.path)).toEqual(["/k2"]);
    expect(gets).toEqual([k2!]);

    gets.length = 0;
    const uncompacted = await readUncompactedSpooledEvents(bucket, 50, exclude);
    expect(uncompacted.map((e) => e.path)).toEqual(["/k2"]);
    expect(gets).toEqual([k2!]);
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

  test("prefers private MEDIA_BUCKET over SITE_BUCKET for spool writes, reads, and compaction", async () => {
    const { sqlite, db } = setupDb();
    const media = createMemoryR2();
    const mirror = createMemoryR2();
    const env = {
      DB: db,
      MEDIA_BUCKET: media.bucket,
      SITE_BUCKET: mirror.bucket,
      SITE_ORIGIN: "https://blog.example",
    } as unknown as RinEnv;
    const nowSec = Math.floor(Date.UTC(2026, 11, 22, 14, 0, 0) / 1000);

    try {
      await recordAnalyticsEvent(
        db,
        {
          metric: METRIC.VISIT,
          pagePath: "/private-spool",
          ip: "198.51.100.42",
          region: "US",
          nowSec: nowSec - 15,
        },
        env,
      );
      expect(media.puts).toHaveLength(1);
      expect(mirror.puts).toHaveLength(0);

      const ts = await queryAnalyticsTimeseries(db, {
        startAt: nowSec - 3600,
        endAt: nowSec + 300,
        granularity: "5m",
        groupBy: "page",
        nowSec,
        env,
      });
      expect(ts.visits.total).toBe(1);

      const recent = await queryRecentAnalyticsEvents(db, {
        limit: 10,
        metric: "all",
        siteOrigin: "https://blog.example",
        env,
      });
      expect(recent.items.map((i) => i.path)).toEqual(["/private-spool"]);

      await compactAnalyticsBuckets(db, { nowSec, env });
      expect(
        [...media.store.keys()].filter((k) => k.startsWith(ANALYTICS_SPOOL_PREFIX)),
      ).toHaveLength(0);
      expect(mirror.puts).toHaveLength(0);
    } finally {
      sqlite.close();
    }
  });

  test("drainSpooledAnalyticsEvents paginates across multiple cursor batches", async () => {
    const objects = Array.from({ length: 250 }, (_, i) => ({
      key: `${ANALYTICS_SPOOL_PREFIX}${String(1700000000 + i).padStart(10, "0")}_${String(i).padStart(4, "0")}.ndjson`,
      body: `${JSON.stringify({
        ts: 1700000000 + i,
        metric: METRIC.VISIT,
        path: `/p/${i}`,
        region: "US",
        ip: "198.51.100.1",
        referer: "",
      })}\n`,
    }));
    const byKey = new Map(objects.map((o) => [o.key, o.body]));
    let listCalls = 0;
    const bucket = {
      async list(options?: R2ListOptions) {
        listCalls += 1;
        const start = options?.cursor ? Number(options.cursor) : 0;
        const limit = options?.limit ?? 200;
        const slice = objects.slice(start, start + limit).map((o) => ({ key: o.key, size: 10 }));
        const next = start + slice.length;
        return {
          objects: slice,
          truncated: next < objects.length,
          cursor: next < objects.length ? String(next) : undefined,
          delimitedPrefixes: [],
        };
      },
      async get(key: string) {
        const body = byKey.get(key);
        return body === undefined ? null : { key, size: body.length, text: async () => body };
      },
      async put() {},
      async delete() {},
    } as unknown as R2Bucket;

    const drained = await drainSpooledAnalyticsEvents(bucket, 1000, undefined, 5);
    expect(listCalls).toBe(2);
    expect(drained.keys).toHaveLength(250);
    expect(drained.events).toHaveLength(250);
  });
});
