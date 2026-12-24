import { Database } from "bun:sqlite";
import { beforeEach, describe, expect, test } from "bun:test";
import { BUNDLED_MIGRATIONS } from "@openrin/db/migrations";
import type { RinEnv } from "@openrin/server";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import {
  compactAnalyticsBuckets,
  enqueueOpportunisticCompaction,
  maybeRunOpportunisticCompaction,
  resetOpportunisticCompactionGate,
} from "../core/compactor.ts";
import { ANALYTICS_INSIGHTS_MIGRATIONS } from "../migrations.ts";
import { analyticsInsightsServerPlugin } from "../server.ts";

function setupInsightsDb() {
  const sqlite = new Database(":memory:");
  for (const mig of BUNDLED_MIGRATIONS) {
    sqlite.exec(mig.sql);
  }
  for (const mig of ANALYTICS_INSIGHTS_MIGRATIONS) {
    sqlite.exec(mig.sql);
  }
  return { sqlite, db: createSqliteD1Mock(sqlite) as unknown as D1Database };
}

describe("analytics-insights opportunistic compaction gate", () => {
  beforeEach(() => {
    resetOpportunisticCompactionGate();
  });

  test("queue handler bypasses isolate gate immediately after enqueue while preserving D1 interval guard", async () => {
    const { sqlite, db } = setupInsightsDb();
    const sent: unknown[] = [];
    const env = {
      DB: db,
      TASK_QUEUE: {
        send: async (msg: unknown) => {
          sent.push(msg);
        },
        sendBatch: async () => {},
      },
    } as unknown as RinEnv;

    const nowSec = Math.floor(Date.now() / 1000);
    sqlite
      .prepare(
        "INSERT INTO analytics_events (ts, metric, path, region, ip, referer) VALUES (?, 0, '/p', 'US', '198.51.100.1', '')",
      )
      .run(nowSec - 10);
    expect(enqueueOpportunisticCompaction(env)).toBe(true);
    expect(sent).toHaveLength(1);

    // Without bypassIsolateGate, the isolate gate suppresses execution in the same isolate.
    expect(await maybeRunOpportunisticCompaction(db, nowSec)).toBe(false);

    // With bypassIsolateGate (used by the queue consumer), compaction runs once.
    expect(await maybeRunOpportunisticCompaction(db, nowSec, { bypassIsolateGate: true })).toBe(
      true,
    );

    // Subsequent immediate calls still respect the D1 COMPACT_MIN_INTERVAL_SEC guard.
    expect(await maybeRunOpportunisticCompaction(db, nowSec + 1, { bypassIsolateGate: true })).toBe(
      false,
    );
  });

  test("marks analytics-insights:compact as silent in enqueueTask and queue.register, and executes 0 D1 writes when idle", async () => {
    const { sqlite, db } = setupInsightsDb();
    try {
      const sent: Array<Record<string, unknown>> = [];
      const env = {
        DB: db,
        TASK_QUEUE: {
          send: async (msg: unknown) => {
            sent.push(msg as Record<string, unknown>);
          },
          sendBatch: async () => {},
        },
      } as unknown as RinEnv;
      expect(enqueueOpportunisticCompaction(env)).toBe(true);
      expect(sent[0]?._job).toEqual({ id: "", silent: true });

      let registeredOpts: Record<string, unknown> | undefined;
      analyticsInsightsServerPlugin.apply(
        {
          require: (name: string) => {
            if (name === "router") return { lazy: () => () => {} };
            if (name === "cron") return { register: () => () => {} };
            throw new Error(`unexpected require: ${name}`);
          },
          provide: () => ({}),
          onDispose: () => {},
          on: () => {},
          inject: (deps: string[], fn: (sub: unknown) => void) => {
            if (deps.includes("queue")) {
              fn({
                require: () => ({
                  register: (_id: string, _handler: unknown, opts: Record<string, unknown>) => {
                    registeredOpts = opts;
                    return () => {};
                  },
                }),
                onDispose: () => {},
              });
            }
          },
        } as never,
        {} as never,
      );
      expect(registeredOpts?.silent).toBe(true);

      const writes: string[] = [];
      const origPrepare = db.prepare.bind(db);
      db.prepare = ((sql: string) => {
        if (/^\s*(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(sql)) writes.push(sql);
        return origPrepare(sql);
      }) as D1Database["prepare"];
      try {
        const res = await compactAnalyticsBuckets(db, { nowSec: Math.floor(Date.now() / 1000) });
        expect(res.ok).toBe(true);
      } finally {
        db.prepare = origPrepare;
      }
      expect(writes).toEqual([]);
    } finally {
      sqlite.close();
    }
  });
});
