import { Database } from "bun:sqlite";
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { BLOG_SETTING_KEYS } from "@openrin/blog-core/contracts";
import { BUNDLED_MIGRATIONS } from "@openrin/db/migrations";
import type { RinEnv } from "@openrin/server";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import { encodeRollupPayload, makeSectionTag } from "../core/codec.ts";
import {
  compactAnalyticsBuckets,
  enqueueOpportunisticCompaction,
  maybeRunOpportunisticCompaction,
  parseCompactionStateJson,
  readBucketStorageStats,
  readCompactionState,
  resetOpportunisticCompactionGate,
  shouldCheckOpportunisticCompaction,
} from "../core/compactor.ts";
import {
  type AnalyticsCompactionState,
  COMPACT_EVENTS_BATCH_LIMIT,
  COMPACT_LEGACY_BATCH_LIMIT,
  COMPACT_LOCK_KEY,
  COMPACT_MIN_INTERVAL_SEC,
  computeRetentionCutoffs,
  DIMENSION,
  floorToStep,
  MAX_RECENT_RAW_EVENTS,
  METRIC,
  OPPORTUNISTIC_CHECK_INTERVAL_MS,
  RETENTION_RAW_SEC,
  TIER,
  TIER_STEP,
} from "../core/constants.ts";
import {
  decodeRecentRingJson,
  RECENT_RING_KV_KEY,
  RECENT_RING_PLUGIN_ID,
} from "../core/recent-ring.ts";
import {
  ANALYTICS_RECENT_KEY,
  ANALYTICS_SPOOL_PREFIX,
  type SpooledAnalyticsEvent,
  spoolAnalyticsEventsToR2,
} from "../core/spool.ts";
import { ANALYTICS_INSIGHTS_MIGRATIONS } from "../migrations.ts";
import { queryAnalyticsTimeseries } from "../server/query.ts";
import { queryRecentAnalyticsEvents } from "../server/recent.ts";

const NOW = Math.floor(Date.UTC(2026, 10, 15, 12, 0, 0) / 1000);
const STATE_KEY = BLOG_SETTING_KEYS.ANALYTICS_INSIGHTS_STATE;
const ZERO_RESULT = {
  ok: true,
  rolled5mTo1h: 0,
  rolled1hTo1d: 0,
  prunedExpired: 0,
  foldedTailRows: 0,
  prunedOverflowRows: 0,
};
const activeSpies: Array<{ mockRestore: () => void }> = [];
const openDbs: Database[] = [];

function trackSpy<T extends { mockRestore: () => void }>(spy: T): T {
  activeSpies.push(spy);
  return spy;
}

afterEach(() => {
  for (const spy of activeSpies.splice(0)) spy.mockRestore();
  for (const sqlite of openDbs.splice(0)) sqlite.close();
  resetOpportunisticCompactionGate();
});

function setupDb(insights = true) {
  const sqlite = new Database(":memory:");
  openDbs.push(sqlite);
  for (const mig of BUNDLED_MIGRATIONS) sqlite.exec(mig.sql);
  if (insights) for (const mig of ANALYTICS_INSIGHTS_MIGRATIONS) sqlite.exec(mig.sql);
  return { sqlite, db: createSqliteD1Mock(sqlite) as unknown as D1Database };
}

function createMemoryR2() {
  const store = new Map<string, string>();
  const deletes: string[] = [];
  const bucket = {
    async get(key: string) {
      const val = store.get(key);
      return val === undefined ? null : { key, size: val.length, text: async () => val };
    },
    async put(key: string, value: unknown) {
      store.set(key, String(value));
      return { key };
    },
    async delete(keys: string | string[]) {
      for (const k of Array.isArray(keys) ? keys : [keys]) {
        deletes.push(k);
        store.delete(k);
      }
    },
    async list(options?: { prefix?: string; limit?: number }) {
      const limit = options?.limit ?? 1000;
      const filtered = [...store.keys()].filter((k) => k.startsWith(options?.prefix ?? "")).sort();
      const objects = filtered
        .slice(0, limit)
        .map((key) => ({ key, size: store.get(key)?.length ?? 0 }));
      return { objects, truncated: filtered.length > limit, delimitedPrefixes: [] };
    },
  } as unknown as R2Bucket;
  return { bucket, store, deletes };
}

function makeEnv(db: D1Database, bucket?: R2Bucket, queue?: unknown): RinEnv {
  return { DB: db, SITE_BUCKET: bucket, TASK_QUEUE: queue } as unknown as RinEnv;
}

function spoolEv(ts: number, path = "/spool"): SpooledAnalyticsEvent {
  return { ts, metric: METRIC.VISIT, path, region: "US", ip: "203.0.113.9", referer: "" };
}

function num(sqlite: Database, sql: string, ...args: unknown[]): number {
  const row = sqlite.query(sql).get(...(args as [])) as Record<string, number> | null;
  return Number(Object.values(row ?? { v: 0 })[0] ?? 0);
}

function rows(sqlite: Database, sql: string, ...args: unknown[]): unknown[] {
  return sqlite.query(sql).all(...(args as []));
}

function execSql(sqlite: Database, sql: string, ...args: unknown[]) {
  sqlite.query(sql).run(...(args as []));
}

const EVENT_SQL =
  "INSERT INTO analytics_events (ts, metric, path, region, ip, referer) VALUES (?, ?, ?, 'US', '1.2.3.4', '')";
const LEGACY_SQL =
  "INSERT INTO analytics_buckets (tier, dimension, bucket_ts, metric, dim_key, count) VALUES (0, 0, ?, 0, '', ?)";
const SETTING_UPSERT =
  "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 0, '') " +
  "ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json";
const SELECT_SETTING = "SELECT value_json FROM site_settings WHERE key = ?";

function insertEvent(
  sqlite: Database,
  ts: number,
  metric: 0 | 1 = METRIC.VISIT,
  path = "/p",
): number {
  const r = sqlite.query(EVENT_SQL).run(ts, metric, path);
  return Number(r.lastInsertRowid);
}

function insertRollup(
  sqlite: Database,
  tier: number,
  ts: number,
  visits: number,
  payload?: Uint8Array,
) {
  execSql(
    sqlite,
    "INSERT INTO analytics_rollups VALUES (?, ?, ?, 0, ?)",
    tier,
    ts,
    visits,
    payload ?? encodeRollupPayload(new Map()),
  );
}

function writeStateRow(sqlite: Database, value: unknown) {
  execSql(
    sqlite,
    SETTING_UPSERT,
    STATE_KEY,
    typeof value === "string" ? value : JSON.stringify(value),
  );
}

function readStateJson(sqlite: Database): string | undefined {
  return (sqlite.query(SELECT_SETTING).get(STATE_KEY) as { value_json: string } | null)?.value_json;
}

function spoolKeysLeft(store: Map<string, string>): number {
  return [...store.keys()].filter((k) => k.startsWith(ANALYTICS_SPOOL_PREFIX)).length;
}

function rollupRows(sqlite: Database) {
  return rows(
    sqlite,
    "SELECT tier, bucket_ts, visits, comments FROM analytics_rollups ORDER BY tier, bucket_ts",
  ) as Array<{
    tier: number;
    bucket_ts: number;
    visits: number;
    comments: number;
  }>;
}

function sumVisits(sqlite: Database, tier?: number): number {
  return tier === undefined
    ? num(sqlite, "SELECT COALESCE(SUM(visits), 0) FROM analytics_rollups")
    : num(sqlite, "SELECT COALESCE(SUM(visits), 0) FROM analytics_rollups WHERE tier = ?", tier);
}

function readRing(sqlite: Database): SpooledAnalyticsEvent[] {
  const row = sqlite
    .query("SELECT value_json FROM plugin_kv WHERE plugin_id = ? AND key = ?")
    .get(RECENT_RING_PLUGIN_ID, RECENT_RING_KV_KEY) as { value_json: string } | null;
  return decodeRecentRingJson(row?.value_json);
}

function getLockRow(sqlite: Database): { value_json: string } | null {
  return sqlite
    .query("SELECT value_json FROM site_settings WHERE key = ?")
    .get(COMPACT_LOCK_KEY) as {
    value_json: string;
  } | null;
}

const stateOf = readCompactionState;
const shouldCheck = shouldCheckOpportunisticCompaction;
const runMaybe = maybeRunOpportunisticCompaction;

function runCompact(db: D1Database, nowSec = NOW, env?: RinEnv) {
  return compactAnalyticsBuckets(db, { nowSec, env });
}

function silenceWarn() {
  return trackSpy(spyOn(console, "warn").mockImplementation(() => {}));
}

function runInTx(sqlite: Database, fn: () => void) {
  sqlite.exec("BEGIN");
  try {
    fn();
    sqlite.exec("COMMIT");
  } catch (err) {
    sqlite.exec("ROLLBACK");
    throw err;
  }
}

describe("Track 1: compactor spec and invariants", () => {
  test("re-exports parseCompactionStateJson, readBucketStorageStats and readCompactionState", async () => {
    const { sqlite, db } = setupDb();
    const fallback = { lastCompactedAt: null, lastPrunedRows: 0 };
    expect(parseCompactionStateJson(undefined)).toEqual(fallback);
    expect(parseCompactionStateJson("{broken")).toEqual(fallback);
    const json = JSON.stringify({
      lastCompactedAt: "2026-11-01T00:00:00.000Z",
      lastPrunedRows: 4,
      compactedUpToId: 9,
    });
    expect(parseCompactionStateJson(json)).toMatchObject(JSON.parse(json));
    expect(await stateOf(db)).toEqual(fallback);
    writeStateRow(sqlite, "{broken");
    expect(await stateOf(db)).toEqual(fallback);
    await expect(stateOf(db, { strict: true })).rejects.toThrow();
    writeStateRow(sqlite, { lastCompactedAt: "2026-11-02T00:00:00.000Z", lastPrunedRows: 2 });
    insertRollup(sqlite, TIER.FINE_5M, NOW - 600, 3);
    insertRollup(sqlite, TIER.DAILY_1D, NOW - 86400, 4);
    sqlite.query("INSERT INTO analytics_dict (dim, val) VALUES (1, '/p')").run();
    insertEvent(sqlite, NOW - 10);
    const stats = await readBucketStorageStats(db);
    expect(stats.tiers).toEqual({ fine5m: 1, hourly1h: 0, daily1d: 1 });
    expect(stats.totalRows).toBe(2);
    expect([stats.rawEvents, stats.dictEntries, stats.lastPrunedRows]).toEqual([1, 1, 2]);
    expect(stats.estimatedBytes).toBeGreaterThan(0);
    expect(stats.lastCompactedAt).toBe("2026-11-02T00:00:00.000Z");
  });

  test("conserves counts across 5m -> 1h -> 1d rollups and is idempotent at the same nowSec", async () => {
    const { sqlite, db } = setupDb();
    const { cutoff5m, cutoff1h } = computeRetentionCutoffs(NOW);
    for (let i = 0; i < 10; i++) insertEvent(sqlite, NOW - 120, METRIC.VISIT);
    for (let i = 0; i < 3; i++) insertEvent(sqlite, NOW - 60, METRIC.COMMENT);
    for (let i = 0; i < 6; i++) insertEvent(sqlite, cutoff5m - 600, METRIC.VISIT);
    for (let i = 0; i < 4; i++) insertEvent(sqlite, cutoff1h - 600, METRIC.VISIT);
    insertRollup(sqlite, TIER.FINE_5M, cutoff5m - 3600, 5);
    insertRollup(sqlite, TIER.HOURLY_1H, cutoff1h - 3600, 7);
    const first = await runCompact(db, NOW);
    expect(first).toMatchObject({ ok: true, rolled5mTo1h: 1, rolled1hTo1d: 1 });
    expect(sumVisits(sqlite)).toBe(32);
    expect(sumVisits(sqlite, TIER.DAILY_1D)).toBe(11);
    expect(num(sqlite, "SELECT COALESCE(SUM(comments), 0) FROM analytics_rollups")).toBe(3);
    expect(first.storage.tiers).toEqual((await readBucketStorageStats(db)).tiers);
    const afterFirst = rollupRows(sqlite);
    expect(afterFirst.every((r) => r.tier !== TIER.FINE_5M || r.bucket_ts >= cutoff5m)).toBe(true);
    const all1hInRange = afterFirst.every(
      (r) => r.tier !== TIER.HOURLY_1H || r.bucket_ts >= cutoff1h,
    );
    expect(all1hInRange).toBe(true);
    const second = await runCompact(db, NOW);
    expect(second).toMatchObject(ZERO_RESULT);
    expect(rollupRows(sqlite)).toEqual(afterFirst);
    await runCompact(db, NOW + 60);
    expect(sumVisits(sqlite)).toBe(32);
  });

  test("prunes 1d rollups older than cutoff1d, counts expired rows and leaves no expired rollups", async () => {
    const { sqlite, db } = setupDb();
    const { cutoff1d } = computeRetentionCutoffs(NOW);
    insertRollup(sqlite, TIER.DAILY_1D, cutoff1d - 86400, 9);
    insertRollup(sqlite, TIER.DAILY_1D, cutoff1d - 2 * 86400, 4);
    insertRollup(sqlite, TIER.DAILY_1D, cutoff1d, 3);
    execSql(sqlite, "INSERT INTO analytics_buckets VALUES (2, 0, ?, 0, '', 5)", cutoff1d - 86400);
    const res = await runCompact(db, NOW);
    expect(res.prunedExpired).toBe(3);
    expect(rollupRows(sqlite)).toEqual([
      expect.objectContaining({ tier: TIER.DAILY_1D, bucket_ts: cutoff1d, visits: 3 }),
    ]);
  });

  test("unexpired compact lock returns zeroed result without side effects and expired lock is reclaimed", async () => {
    const { sqlite, db } = setupDb();
    insertEvent(sqlite, NOW - 30);
    await runCompact(db, NOW);
    // Queue fresh work while another owner holds an unexpired lock.
    insertEvent(sqlite, NOW + 10);
    const heldToken = { token: "other-owner", expiresAt: Date.now() + 60_000 };
    execSql(sqlite, SETTING_UPSERT, COMPACT_LOCK_KEY, JSON.stringify(heldToken));
    const stateBefore = readStateJson(sqlite);
    const rollupsBefore = rollupRows(sqlite);
    expect(await runCompact(db, NOW + 600)).toMatchObject(ZERO_RESULT);
    expect(readStateJson(sqlite)).toEqual(stateBefore);
    expect(rollupRows(sqlite)).toEqual(rollupsBefore);
    expect(num(sqlite, "SELECT COUNT(*) FROM analytics_events")).toBe(2);
    expect(JSON.parse(String(getLockRow(sqlite)?.value_json)).token).toBe("other-owner");
    execSql(
      sqlite,
      "UPDATE site_settings SET value_json = ? WHERE key = ?",
      JSON.stringify({ token: "stale", expiresAt: Date.now() - 1000 }),
      COMPACT_LOCK_KEY,
    );
    const reclaimed = await runCompact(db, NOW + 600);
    expect(reclaimed.ok).toBe(true);
    expect(sumVisits(sqlite)).toBe(2);
    expect(getLockRow(sqlite)).toBeNull();
  });

  test("fenced lock ownership prevents an aborted run from releasing a replacement owner's lock", async () => {
    const { sqlite, db } = setupDb();
    const { cutoff5m } = computeRetentionCutoffs(NOW);
    insertRollup(sqlite, TIER.FINE_5M, cutoff5m - 3600, 5, new Uint8Array([99, 255]));
    const origBatch = db.batch.bind(db);
    let replaced = false;
    const spy = spyOn(db, "batch").mockImplementation(
      async <T = unknown>(stmts: D1PreparedStatement[]) => {
        const out = await origBatch<T>(stmts);
        if (!replaced && getLockRow(sqlite)) {
          replaced = true;
          execSql(
            sqlite,
            SETTING_UPSERT,
            COMPACT_LOCK_KEY,
            JSON.stringify({ token: "replacement-owner", expiresAt: Date.now() + 60_000 }),
          );
        }
        return out;
      },
    );
    trackSpy(spy);
    await expect(runCompact(db, NOW)).rejects.toThrow();
    expect(JSON.parse(String(getLockRow(sqlite)?.value_json)).token).toBe("replacement-owner");
  });

  test("corrupt strict state JSON or undecodable old rollup throws loudly and releases the lock", async () => {
    const { sqlite, db } = setupDb();
    writeStateRow(sqlite, "{not-json");
    await expect(runCompact(db, NOW)).rejects.toThrow();
    expect(getLockRow(sqlite)).toBeNull();
    writeStateRow(sqlite, { lastCompactedAt: null, lastPrunedRows: 0 });
    const { cutoff5m } = computeRetentionCutoffs(NOW);
    const badPayload = new Uint8Array([99, 255]);
    insertRollup(sqlite, TIER.FINE_5M, cutoff5m - 3600, 5, badPayload);
    const before = rollupRows(sqlite);
    await expect(runCompact(db, NOW)).rejects.toThrow();
    expect(getLockRow(sqlite)).toBeNull();
    expect(rollupRows(sqlite)).toEqual(before);
    expect((await stateOf(db)).lastCompactedAt).toBeNull();
  });

  test("missing analytics tables return ok:true zeroed result; non-missing-table errors throw", async () => {
    const unmigrated = setupDb(false);
    const res = await runCompact(unmigrated.db, NOW);
    expect(res).toMatchObject(ZERO_RESULT);
    expect(res.storage.tiers).toEqual({ fine5m: 0, hourly1h: 0, daily1d: 0 });
    expect(getLockRow(unmigrated.sqlite)).toBeNull();
    const partial = setupDb(true);
    partial.sqlite.exec("DROP TABLE analytics_rollups");
    expect(await runCompact(partial.db, NOW)).toMatchObject(ZERO_RESULT);
    expect(getLockRow(partial.sqlite)).toBeNull();
    const ioFail = setupDb();
    const spy = spyOn(ioFail.db, "batch").mockRejectedValue(new Error("D1 internal failure"));
    trackSpy(spy);
    await expect(runCompact(ioFail.db, NOW)).rejects.toThrow("D1 internal failure");
  });

  test("drains late analytics_buckets rows even when legacyMigrated was already true", async () => {
    const { sqlite, db } = setupDb();
    sqlite
      .prepare(
        "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 0, ?)",
      )
      .run(
        STATE_KEY,
        JSON.stringify({ lastCompactedAt: null, lastPrunedRows: 0, legacyMigrated: true }),
        new Date(NOW * 1000).toISOString(),
      );
    expect((await stateOf(db)).legacyMigrated).toBe(true);
    execSql(sqlite, LEGACY_SQL, NOW - 120, 5);
    const late = await runCompact(db, NOW);
    expect(late.ok).toBe(true);
    expect(sumVisits(sqlite, TIER.FINE_5M)).toBe(5);
    expect(num(sqlite, "SELECT COUNT(*) FROM analytics_buckets")).toBe(0);
    expect((await stateOf(db)).legacyMigrated).toBe(true);
  });

  test("legacy partial batch reports legacyMigrated false until every row is drained", async () => {
    const { sqlite, db } = setupDb();
    const total = COMPACT_LEGACY_BATCH_LIMIT + 1;
    const stmt = sqlite.query(LEGACY_SQL);
    runInTx(sqlite, () => {
      for (let i = 0; i < total; i++)
        stmt.run(NOW - 300_000 + i * 10, i === 0 ? 4 : i === total - 1 ? 3 : 0);
    });
    await runCompact(db, NOW);
    expect(num(sqlite, "SELECT COUNT(*) FROM analytics_buckets")).toBe(1);
    expect((await stateOf(db)).legacyMigrated).toBe(false);
    expect(sumVisits(sqlite)).toBe(4);
    await runCompact(db, NOW + 10);
    expect(num(sqlite, "SELECT COUNT(*) FROM analytics_buckets")).toBe(0);
    expect((await stateOf(db)).legacyMigrated).toBe(true);
    expect(sumVisits(sqlite)).toBe(7);
  });

  test("raw pruning never touches uncompacted events even when older than retention", async () => {
    const { sqlite, db } = setupDb();
    const total = COMPACT_EVENTS_BATCH_LIMIT + 5;
    const stmt = sqlite.query(
      "INSERT INTO analytics_events (ts, metric, path, region, ip, referer) VALUES (?, 0, '/old', 'US', '1', '')",
    );
    runInTx(sqlite, () => {
      for (let i = 0; i < total; i++) stmt.run(NOW - RETENTION_RAW_SEC - 1000);
    });
    await runCompact(db, NOW);
    expect((await stateOf(db)).compactedUpToId).toBe(COMPACT_EVENTS_BATCH_LIMIT);
    expect(
      rows(
        sqlite,
        "SELECT MIN(id) AS minId, MAX(id) AS maxId, COUNT(*) AS c FROM analytics_events",
      ),
    ).toEqual([{ minId: COMPACT_EVENTS_BATCH_LIMIT + 1, maxId: total, c: 5 }]);
  });

  test("raw pruning enforces RETENTION_RAW_SEC and MAX_RECENT_RAW_EVENTS independently", async () => {
    // Age-only below capacity
    const ageDb = setupDb();
    for (let i = 0; i < 3; i++)
      insertEvent(ageDb.sqlite, NOW - RETENTION_RAW_SEC - 10, METRIC.VISIT, "/old");
    for (let i = 0; i < 5; i++) insertEvent(ageDb.sqlite, NOW - 60, METRIC.VISIT, "/recent");
    const ageRes = await runCompact(ageDb.db, NOW);
    expect(ageRes.storage.rawEvents).toBe(5);
    expect(rows(ageDb.sqlite, "SELECT DISTINCT path FROM analytics_events")).toEqual([
      { path: "/recent" },
    ]);
    // Capacity-only within retention
    const capDb = setupDb();
    for (let i = 0; i < MAX_RECENT_RAW_EVENTS + 12; i++)
      insertEvent(capDb.sqlite, NOW - 60, METRIC.VISIT, "/fresh");
    const capRes = await runCompact(capDb.db, NOW);
    expect(capRes.prunedOverflowRows).toBe(12);
    expect(capRes.storage.rawEvents).toBe(MAX_RECENT_RAW_EVENTS);
    expect(capRes.storage.uncompactedEvents).toBe(0);
    expect(capRes.storage.estimatedBytes).toBeGreaterThan(0);
    expect(capRes.storage.totalRows).toBeGreaterThan(0);
    const state = await stateOf(capDb.db);
    expect(state.lastPrunedRows).toBe(
      capRes.prunedExpired + capRes.foldedTailRows + capRes.prunedOverflowRows,
    );
    expect(capRes.storage.lastPrunedRows).toBe(state.lastPrunedRows);
    expect(state.storageBytes).toBe(capRes.storage.estimatedBytes);
    expect(state.tierCounts).toEqual(capRes.storage.tiers);
  });

  test("exact cutoff boundaries route cutoff-1 vs cutoff into expected tiers", async () => {
    const { sqlite, db } = setupDb();
    const { cutoff5m, cutoff1h, cutoff1d } = computeRetentionCutoffs(NOW);
    insertEvent(sqlite, cutoff5m, METRIC.VISIT, "/at5m");
    insertEvent(sqlite, cutoff5m - 1, METRIC.VISIT, "/before5m");
    insertEvent(sqlite, cutoff1h, METRIC.VISIT, "/at1h");
    insertEvent(sqlite, cutoff1h - 1, METRIC.VISIT, "/before1h");
    insertEvent(sqlite, cutoff1d, METRIC.VISIT, "/at1d");
    insertEvent(sqlite, cutoff1d - 1, METRIC.VISIT, "/before1d");
    await runCompact(db, NOW);
    const actual = rollupRows(sqlite).map((r) => `${r.tier}:${r.bucket_ts}=${r.visits}`);
    expect(actual).toEqual([
      `${TIER.FINE_5M}:${cutoff5m}=1`,
      `${TIER.HOURLY_1H}:${cutoff1h}=1`,
      `${TIER.HOURLY_1H}:${floorToStep(cutoff5m - 1, TIER_STEP[TIER.HOURLY_1H])}=1`,
      `${TIER.DAILY_1D}:${cutoff1d}=1`,
      `${TIER.DAILY_1D}:${floorToStep(cutoff1h - 1, TIER_STEP[TIER.DAILY_1D])}=1`,
    ]);
    expect(sumVisits(sqlite)).toBe(5);
  });

  test("folds R2 spool and migrates legacy recent ring with dedupe, deleting consumed keys", async () => {
    const { sqlite, db } = setupDb();
    const { bucket, store, deletes } = createMemoryR2();
    const shared = spoolEv(NOW - 50, "/shared");
    await spoolAnalyticsEventsToR2(bucket, [shared, spoolEv(NOW - 40, "/spool-only")]);
    store.set(ANALYTICS_RECENT_KEY, JSON.stringify([shared, spoolEv(NOW - 30, "/legacy-only")]));
    insertEvent(sqlite, NOW - 20, METRIC.VISIT, "/d1");
    const res = await runCompact(db, NOW, makeEnv(db, bucket));
    expect(res.ok).toBe(true);
    expect(sumVisits(sqlite)).toBe(3);
    expect(store.has(ANALYTICS_RECENT_KEY)).toBe(false);
    expect(spoolKeysLeft(store)).toBe(0);
    expect(deletes.some((k) => k.startsWith(ANALYTICS_SPOOL_PREFIX))).toBe(true);
    expect(readRing(sqlite).map((e) => e.path)).toEqual(["/legacy-only", "/spool-only", "/shared"]);
    expect((await stateOf(db)).recentRingMigrated).toBe(true);
  });

  test("legacy ring read failure keeps recentRingMigrated false and preserves legacy object", async () => {
    silenceWarn();
    const { db } = setupDb();
    const { bucket, store, deletes } = createMemoryR2();
    store.set(ANALYTICS_RECENT_KEY, JSON.stringify([spoolEv(NOW - 30)]));
    bucket.get = (async (key: string) => {
      if (key === ANALYTICS_RECENT_KEY) throw new Error("r2 get down");
      return store.has(key) ? { text: async () => store.get(key)! } : null;
    }) as R2Bucket["get"];
    expect((await runCompact(db, NOW, makeEnv(db, bucket))).ok).toBe(true);
    expect(store.has(ANALYTICS_RECENT_KEY)).toBe(true);
    expect(deletes).not.toContain(ANALYTICS_RECENT_KEY);
    expect((await stateOf(db)).recentRingMigrated).toBe(false);
  });

  test("missing legacy ring flips recentRingMigrated to true; failed spool drain still compacts D1", async () => {
    silenceWarn();
    const missingRing = setupDb();
    await runCompact(missingRing.db, NOW, makeEnv(missingRing.db, createMemoryR2().bucket));
    expect((await stateOf(missingRing.db)).recentRingMigrated).toBe(true);
    const failingSpool = setupDb();
    const r2b = createMemoryR2();
    await spoolAnalyticsEventsToR2(r2b.bucket, [spoolEv(NOW - 15)]);
    r2b.bucket.list = (async () => {
      throw new Error("list unavailable");
    }) as R2Bucket["list"];
    insertEvent(failingSpool.sqlite, NOW - 10, METRIC.VISIT, "/d1-only");
    const res = await runCompact(failingSpool.db, NOW, makeEnv(failingSpool.db, r2b.bucket));
    expect(res.ok).toBe(true);
    expect(sumVisits(failingSpool.sqlite)).toBe(1);
    expect((await stateOf(failingSpool.db)).compactedUpToId).toBe(1);
    expect(spoolKeysLeft(r2b.store)).toBe(1);
  });

  test("spool delete and legacy ring delete failures do not abort compaction or lose D1 state", async () => {
    silenceWarn();
    const { sqlite, db } = setupDb();
    const { bucket, store } = createMemoryR2();
    await spoolAnalyticsEventsToR2(bucket, [spoolEv(NOW - 45, "/spooled")]);
    store.set(ANALYTICS_RECENT_KEY, JSON.stringify([spoolEv(NOW - 35, "/legacy")]));
    insertEvent(sqlite, NOW - 25, METRIC.VISIT, "/d1");
    const origDelete = bucket.delete.bind(bucket);
    bucket.delete = (async (keys: string | string[]) => {
      throw new Error(`denied: ${JSON.stringify(keys)}`);
    }) as R2Bucket["delete"];
    const first = await runCompact(db, NOW, makeEnv(db, bucket));
    expect(first.ok).toBe(true);
    expect(sumVisits(sqlite)).toBe(2);
    expect(store.has(ANALYTICS_RECENT_KEY)).toBe(true);
    expect(spoolKeysLeft(store)).toBe(1);
    let state = await stateOf(db);
    expect(state.compactedUpToId).toBe(1);
    expect(state.recentRingMigrated).toBe(false);
    bucket.delete = origDelete;
    const second = await runCompact(db, NOW + 60, makeEnv(db, bucket));
    expect(second.ok).toBe(true);
    state = await stateOf(db);
    expect(state.recentRingMigrated).toBe(true);
    expect(store.has(ANALYTICS_RECENT_KEY)).toBe(false);
    expect(spoolKeysLeft(store)).toBe(0);
    expect(state.compactedUpToId).toBe(1);
  });

  test("retry after R2 delete failure does not replay or double-count undeleted spool objects", async () => {
    silenceWarn();
    const { sqlite, db } = setupDb();
    const { bucket, store } = createMemoryR2();
    const env = makeEnv(db, bucket);
    const k1 = await spoolAnalyticsEventsToR2(bucket, [spoolEv(NOW - 45, "/spooled")]);
    expect(k1).not.toBeNull();
    const origDelete = bucket.delete.bind(bucket);
    bucket.delete = (async () => {
      throw new Error("delete down");
    }) as R2Bucket["delete"];

    await runCompact(db, NOW, env);
    expect(sumVisits(sqlite)).toBe(1);
    expect(spoolKeysLeft(store)).toBe(1);
    expect((await stateOf(db)).pendingDeleteSpoolKeys).toEqual([k1!]);

    const tsBetween = await queryAnalyticsTimeseries(db, {
      startAt: NOW - 3600,
      endAt: NOW + 300,
      granularity: "5m",
      groupBy: "metric",
      nowSec: NOW,
      env,
    });
    expect(tsBetween.visits.total).toBe(1);
    const recentBetween = await queryRecentAnalyticsEvents(db, {
      limit: 10,
      metric: "all",
      env,
    });
    expect(recentBetween.items).toHaveLength(1);
    expect(recentBetween.totalBuffered).toBe(1);

    bucket.delete = origDelete;
    await runCompact(db, NOW + 60, env);
    expect(spoolKeysLeft(store)).toBe(0);
    expect(sumVisits(sqlite)).toBe(1);
    expect(readRing(sqlite)).toHaveLength(1);
    expect((await stateOf(db)).pendingDeleteSpoolKeys).toBeUndefined();
  });

  test("retry after R2 delete failure folds only newly arrived spool objects and deletes both keys", async () => {
    silenceWarn();
    const { sqlite, db } = setupDb();
    const { bucket, store } = createMemoryR2();
    const env = makeEnv(db, bucket);
    const k1 = await spoolAnalyticsEventsToR2(bucket, [spoolEv(NOW - 45, "/first")]);
    const origDelete = bucket.delete.bind(bucket);
    bucket.delete = (async () => {
      throw new Error("delete down");
    }) as R2Bucket["delete"];

    await runCompact(db, NOW, env);
    expect(sumVisits(sqlite)).toBe(1);
    expect((await stateOf(db)).pendingDeleteSpoolKeys).toEqual([k1!]);

    const k2 = await spoolAnalyticsEventsToR2(bucket, [spoolEv(NOW - 20, "/second")]);
    const tsBetween = await queryAnalyticsTimeseries(db, {
      startAt: NOW - 3600,
      endAt: NOW + 300,
      granularity: "5m",
      groupBy: "metric",
      nowSec: NOW,
      env,
    });
    expect(tsBetween.visits.total).toBe(2);
    const recentBetween = await queryRecentAnalyticsEvents(db, {
      limit: 10,
      metric: "all",
      env,
    });
    expect(recentBetween.items.map((i) => i.path)).toEqual(["/second", "/first"]);

    bucket.delete = origDelete;
    await runCompact(db, NOW + 60, env);
    expect(spoolKeysLeft(store)).toBe(0);
    expect(sumVisits(sqlite)).toBe(2);
    expect(readRing(sqlite).map((e) => e.path)).toEqual(["/second", "/first"]);
    expect(store.has(k1!)).toBe(false);
    expect(store.has(k2!)).toBe(false);
    expect((await stateOf(db)).pendingDeleteSpoolKeys).toBeUndefined();
  });

  test("dict GC preserves referenced entries and deletes orphan entries after rollup pruning", async () => {
    const { sqlite, db } = setupDb();
    sqlite.query("INSERT INTO analytics_dict (dim, val) VALUES (1, '/orphan'), (1, '/kept')").run();
    const keptId = num(sqlite, "SELECT id FROM analytics_dict WHERE val = '/kept'");
    const sections = new Map([
      [makeSectionTag(DIMENSION.PAGE, METRIC.VISIT), new Map([[keptId, 2]])],
    ]);
    insertRollup(sqlite, TIER.FINE_5M, NOW - 300, 2, encodeRollupPayload(sections));
    const orphanExists = () =>
      sqlite.query("SELECT 1 FROM analytics_dict WHERE val = '/orphan'").get() !== null;
    const { cutoff1d } = computeRetentionCutoffs(NOW);
    insertRollup(sqlite, TIER.DAILY_1D, cutoff1d - 86400, 4);
    expect((await runCompact(db, NOW)).prunedExpired).toBe(1);
    expect(orphanExists()).toBe(false);
    expect(sqlite.query("SELECT 1 FROM analytics_dict WHERE val = '/kept'").get()).not.toBeNull();
  });

  test("opportunistic check gate respects < vs >= OPPORTUNISTIC_CHECK_INTERVAL_MS boundaries after a run", async () => {
    const { db } = setupDb();
    resetOpportunisticCompactionGate();
    const baseSec = 2_000_000_000;
    expect(await runMaybe(db, baseSec)).toBe(true);
    const t0 = baseSec * 1000;
    expect(shouldCheck(t0 + OPPORTUNISTIC_CHECK_INTERVAL_MS - 1)).toBe(false);
    expect(await runMaybe(db, baseSec + 10)).toBe(false);
    expect(shouldCheck(t0 + OPPORTUNISTIC_CHECK_INTERVAL_MS)).toBe(true);
  });

  test("enqueueOpportunisticCompaction handles env, queue and gate conditions and rejected sends", async () => {
    silenceWarn();
    resetOpportunisticCompactionGate();
    expect(enqueueOpportunisticCompaction(undefined)).toBe(false);
    expect(enqueueOpportunisticCompaction({} as RinEnv)).toBe(false);
    const sent: unknown[] = [];
    let resolveSend!: () => void;
    const sendDone = new Promise<void>((r) => {
      resolveSend = r;
    });
    const env = makeEnv({} as D1Database, undefined, {
      send: async (msg: unknown) => {
        sent.push(msg);
        resolveSend();
      },
    });
    expect(enqueueOpportunisticCompaction(env)).toBe(true);
    expect(enqueueOpportunisticCompaction(env)).toBe(false);
    await sendDone;
    expect(sent).toEqual([
      { type: "analytics-insights:compact", data: {}, _job: { id: "", silent: true } },
    ]);
    resetOpportunisticCompactionGate();
    let rejectSettled!: () => void;
    const rejectedDone = new Promise<void>((r) => {
      rejectSettled = r;
    });
    const badEnv = makeEnv({} as D1Database, undefined, {
      send: () => {
        queueMicrotask(rejectSettled);
        return Promise.reject(new Error("queue down"));
      },
    });
    expect(enqueueOpportunisticCompaction(badEnv)).toBe(true);
    await rejectedDone;
    await Promise.resolve();
  });

  test("maybeRunOpportunisticCompaction handles gate bypass, min interval boundaries and errors", async () => {
    silenceWarn();
    const { sqlite, db } = setupDb();
    const baseSec = Math.floor(Date.now() / 1000);
    resetOpportunisticCompactionGate();
    writeStateRow(sqlite, {
      lastCompactedAt: new Date(baseSec * 1000).toISOString(),
      lastPrunedRows: 0,
    });
    const at = (sec: number, bypass = true) => runMaybe(db, sec, { bypassIsolateGate: bypass });
    expect(await at(baseSec + COMPACT_MIN_INTERVAL_SEC - 1)).toBe(false);
    expect(await at(baseSec + COMPACT_MIN_INTERVAL_SEC)).toBe(true);
    resetOpportunisticCompactionGate();
    writeStateRow(sqlite, { lastCompactedAt: null, lastPrunedRows: 0 });
    expect(await at(baseSec + 10_000, false)).toBe(true);
    expect(await at(baseSec + 10_001, false)).toBe(false);
    // Bypass works even when the isolate gate is closed.
    writeStateRow(sqlite, { lastCompactedAt: null, lastPrunedRows: 0 });
    expect(await at(baseSec + 10_002, true)).toBe(true);
    sqlite.exec("DROP TABLE site_settings");
    expect(await at(baseSec + 20_000)).toBe(false);

    const quotaDb = {
      prepare: () => ({
        bind() {
          return this;
        },
        first: async () => {
          throw new Error("D1_ERROR: Your account has exceeded D1 write quota");
        },
      }),
    } as unknown as D1Database;
    await expect(runMaybe(quotaDb, baseSec + 30_000, { bypassIsolateGate: true })).rejects.toThrow(
      "exceeded D1 write quota",
    );
  });
});

describe("Track 2: provisional characterization tests", () => {
  test("[provisional] non-date lastCompactedAt string is treated as runnable", async () => {
    const { sqlite, db } = setupDb();
    writeStateRow(sqlite, { lastCompactedAt: "not-a-timestamp", lastPrunedRows: 0 });
    expect(await runMaybe(db, NOW, { bypassIsolateGate: true })).toBe(true);
  });

  test("[provisional] ring write skipped when no spooled/legacy events even if D1 events exist", async () => {
    const { sqlite, db } = setupDb();
    insertEvent(sqlite, NOW - 60, METRIC.VISIT, "/d1-only");
    await runCompact(db, NOW);
    expect(sumVisits(sqlite)).toBe(1);
    expect(readRing(sqlite)).toEqual([]);
    expect(
      num(
        sqlite,
        "SELECT COUNT(*) FROM plugin_kv WHERE plugin_id = ? AND key = ?",
        RECENT_RING_PLUGIN_ID,
        RECENT_RING_KV_KEY,
      ),
    ).toBe(0);
  });

  test("[provisional] spooled event does not advance compactedUpToId", async () => {
    const { sqlite, db } = setupDb();
    const { bucket } = createMemoryR2();
    await spoolAnalyticsEventsToR2(bucket, [spoolEv(NOW - 40, "/s1"), spoolEv(NOW - 30, "/s2")]);
    await runCompact(db, NOW, makeEnv(db, bucket));
    expect(sumVisits(sqlite)).toBe(2);
    expect((await stateOf(db)).compactedUpToId).toBe(0);
    insertEvent(sqlite, NOW - 20);
    sqlite.exec("UPDATE analytics_events SET id = 42");
    await runCompact(db, NOW + 30);
    await spoolAnalyticsEventsToR2(bucket, [spoolEv(NOW - 10, "/s3")]);
    await runCompact(db, NOW + 60, makeEnv(db, bucket));
    expect((await stateOf(db)).compactedUpToId).toBe(42);
  });

  test("[provisional] dict GC does not run on idle compaction without roll/prune/legacy drain", async () => {
    const { sqlite, db } = setupDb();
    sqlite.query("INSERT INTO analytics_dict (dim, val) VALUES (1, '/orphan')").run();
    await runCompact(db, NOW);
    expect(sqlite.query("SELECT 1 FROM analytics_dict WHERE val = '/orphan'").get()).not.toBeNull();
  });

  test("[provisional] persists interim state before overflow pruning and final state with overflow", async () => {
    const { sqlite, db } = setupDb();
    for (let i = 0; i < MAX_RECENT_RAW_EVENTS + 5; i++) insertEvent(sqlite, NOW - 30);
    const batchStates: AnalyticsCompactionState[] = [];
    const origBatch = db.batch.bind(db);
    const spy = spyOn(db, "batch").mockImplementation(
      async <T = unknown>(stmts: D1PreparedStatement[]) => {
        const out = await origBatch<T>(stmts);
        const raw = readStateJson(sqlite);
        if (raw) batchStates.push(JSON.parse(raw) as AnalyticsCompactionState);
        return out;
      },
    );
    trackSpy(spy);
    const res = await runCompact(db, NOW);
    expect(res.prunedOverflowRows).toBe(5);
    const interim = batchStates.filter((s) => !s.tierCounts);
    expect(interim.length).toBeGreaterThanOrEqual(1);
    expect(interim[0]?.lastPrunedRows).toBe(res.prunedExpired + res.foldedTailRows);
    const finalState = await stateOf(db);
    expect(finalState.lastPrunedRows).toBe(5);
    expect(finalState.tierCounts).toEqual(res.storage.tiers);
    expect(finalState.compactedUpToId).toBe(interim[0]?.compactedUpToId);
  });

  test("[provisional] spool drain failure plus legacy ring success flips recentRingMigrated true", async () => {
    silenceWarn();
    const { sqlite, db } = setupDb();
    const { bucket, store, deletes } = createMemoryR2();
    await spoolAnalyticsEventsToR2(bucket, [spoolEv(NOW - 50, "/stuck")]);
    store.set(ANALYTICS_RECENT_KEY, JSON.stringify([spoolEv(NOW - 20, "/legacy-ok")]));
    bucket.list = (async () => {
      throw new Error("spool list failed");
    }) as R2Bucket["list"];
    await runCompact(db, NOW, makeEnv(db, bucket));
    expect((await stateOf(db)).recentRingMigrated).toBe(true);
    expect(store.has(ANALYTICS_RECENT_KEY)).toBe(false);
    expect(deletes).toContain(ANALYTICS_RECENT_KEY);
    expect(readRing(sqlite).map((e) => e.path)).toEqual(["/legacy-ok"]);
    expect(spoolKeysLeft(store)).toBe(1);
  });

  test("[provisional] warns on enqueue rejection, spool drain/delete failures and opportunistic failure", async () => {
    const warn = silenceWarn();
    const { sqlite, db } = setupDb();
    resetOpportunisticCompactionGate();
    let settled!: () => void;
    const rejectDone = new Promise<void>((r) => {
      settled = r;
    });
    enqueueOpportunisticCompaction(
      makeEnv(db, undefined, {
        send: () => {
          queueMicrotask(settled);
          return Promise.reject(new Error("enqueue fail"));
        },
      }),
    );
    await rejectDone;
    await Promise.resolve();
    const warned = (part: string) => warn.mock.calls.some((c) => String(c[0]).includes(part));
    expect(warned("Failed to enqueue")).toBe(true);
    const r2 = createMemoryR2();
    await spoolAnalyticsEventsToR2(r2.bucket, [spoolEv(NOW - 10)]);
    r2.bucket.list = (async () => {
      throw new Error("drain fail");
    }) as R2Bucket["list"];
    await runCompact(db, NOW, makeEnv(db, r2.bucket));
    expect(warned("Failed draining R2 analytics spool")).toBe(true);
    const r2b = createMemoryR2();
    await spoolAnalyticsEventsToR2(r2b.bucket, [spoolEv(NOW - 10)]);
    r2b.bucket.delete = (async () => {
      throw new Error("delete fail");
    }) as R2Bucket["delete"];
    await runCompact(db, NOW + 60, makeEnv(db, r2b.bucket));
    expect(warned("Failed deleting drained R2 spool")).toBe(true);
    sqlite.exec("DROP TABLE site_settings");
    expect(await runMaybe(db, NOW + 100, { bypassIsolateGate: true })).toBe(false);
    expect(warned("Opportunistic compaction failed")).toBe(true);
  });

  test("[provisional] warns on legacy ring read and delete failures", async () => {
    const warn = silenceWarn();
    const a = setupDb();
    const r2a = createMemoryR2();
    r2a.store.set(ANALYTICS_RECENT_KEY, JSON.stringify([spoolEv(NOW - 10)]));
    r2a.bucket.get = (async () => {
      throw new Error("get fail");
    }) as R2Bucket["get"];
    await runCompact(a.db, NOW, makeEnv(a.db, r2a.bucket));
    const warned = (part: string) => warn.mock.calls.some((c) => String(c[0]).includes(part));
    expect(warned("Failed reading legacy R2 recent ring buffer")).toBe(true);
    const b = setupDb();
    const r2b = createMemoryR2();
    r2b.store.set(ANALYTICS_RECENT_KEY, JSON.stringify([spoolEv(NOW - 10)]));
    r2b.bucket.delete = (async () => {
      throw new Error("ring delete fail");
    }) as R2Bucket["delete"];
    await runCompact(b.db, NOW, makeEnv(b.db, r2b.bucket));
    expect(warned("Failed deleting legacy R2 recent ring buffer")).toBe(true);
  });

  test("[provisional] normal empty compaction stays within a small db.batch roundtrip budget", async () => {
    const { db } = setupDb();
    let batchCalls = 0;
    const origBatch = db.batch.bind(db);
    const spy = spyOn(db, "batch").mockImplementation(
      async <T = unknown>(stmts: D1PreparedStatement[]) => {
        batchCalls += 1;
        return origBatch<T>(stmts);
      },
    );
    trackSpy(spy);
    expect((await runCompact(db, NOW)).ok).toBe(true);
    expect(batchCalls).toBeGreaterThan(0);
    expect(batchCalls).toBeLessThanOrEqual(6);
  });
});
