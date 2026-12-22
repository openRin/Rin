import { Database } from "bun:sqlite";
import { beforeEach, describe, expect, test } from "bun:test";
import { BUNDLED_MIGRATIONS } from "@openrin/db/migrations";
import type { RinEnv } from "@openrin/server";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import {
  enqueueOpportunisticCompaction,
  maybeRunOpportunisticCompaction,
  resetOpportunisticCompactionGate,
} from "../core/compactor.ts";
import { ANALYTICS_INSIGHTS_MIGRATIONS } from "../migrations.ts";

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
    const { db } = setupInsightsDb();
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
});
