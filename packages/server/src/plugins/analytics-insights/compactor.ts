import type { AnalyticsCompactResponseDTO, AnalyticsStorageStatsDTO } from "@openrin/contracts";
import { SETTING_KEYS } from "@openrin/core";
import { floorToStep } from "./collector.ts";
import {
  type AnalyticsCompactionState,
  CARDINALITY_CAP,
  COMPACT_MIN_INTERVAL_SEC,
  DIMENSION,
  ESTIMATED_BYTES_PER_ROW,
  MAX_TOTAL_ROWS,
  OPPORTUNISTIC_CHECK_INTERVAL_MS,
  OTHER_KEY,
  RETENTION_1D_SEC,
  RETENTION_1H_SEC,
  RETENTION_5M_SEC,
  TIER,
  TIGHT_IP_CAP,
  type TierCode,
} from "./constants.ts";

let lastOpportunisticCheckMs = 0;

function isMissingTableError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes("no such table: analytics_buckets");
}

export async function readCompactionState(db: D1Database): Promise<AnalyticsCompactionState> {
  try {
    const row = await db
      .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
      .bind(SETTING_KEYS.ANALYTICS_INSIGHTS_STATE)
      .first<{ value_json: string }>();
    if (!row?.value_json) {
      return { lastCompactedAt: null, lastPrunedRows: 0 };
    }
    const parsed = JSON.parse(row.value_json) as Partial<AnalyticsCompactionState>;
    return {
      lastCompactedAt: typeof parsed.lastCompactedAt === "string" ? parsed.lastCompactedAt : null,
      lastPrunedRows: typeof parsed.lastPrunedRows === "number" ? parsed.lastPrunedRows : 0,
    };
  } catch {
    return { lastCompactedAt: null, lastPrunedRows: 0 };
  }
}

async function writeCompactionState(
  db: D1Database,
  state: AnalyticsCompactionState,
): Promise<void> {
  const nowIso = new Date().toISOString();
  await db
    .prepare(
      "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 0, ?) " +
        "ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
    )
    .bind(SETTING_KEYS.ANALYTICS_INSIGHTS_STATE, JSON.stringify(state), nowIso)
    .run();
}

export async function readBucketStorageStats(db: D1Database): Promise<AnalyticsStorageStatsDTO> {
  const state = await readCompactionState(db);
  try {
    const res = await db
      .prepare("SELECT tier, COUNT(*) AS cnt FROM analytics_buckets GROUP BY tier")
      .all<{ tier: number; cnt: number }>();

    let fine5m = 0;
    let hourly1h = 0;
    let daily1d = 0;
    for (const row of res.results ?? []) {
      const count = Number(row.cnt ?? 0);
      if (row.tier === TIER.FINE_5M) fine5m = count;
      else if (row.tier === TIER.HOURLY_1H) hourly1h = count;
      else if (row.tier === TIER.DAILY_1D) daily1d = count;
    }

    const totalRows = fine5m + hourly1h + daily1d;
    return {
      totalRows,
      estimatedBytes: totalRows * ESTIMATED_BYTES_PER_ROW,
      tiers: { fine5m, hourly1h, daily1d },
      lastCompactedAt: state.lastCompactedAt,
      lastPrunedRows: state.lastPrunedRows,
    };
  } catch (error) {
    if (isMissingTableError(error)) {
      return {
        totalRows: 0,
        estimatedBytes: 0,
        tiers: { fine5m: 0, hourly1h: 0, daily1d: 0 },
        lastCompactedAt: state.lastCompactedAt,
        lastPrunedRows: state.lastPrunedRows,
      };
    }
    throw error;
  }
}

async function rolloverTier(
  db: D1Database,
  fromTier: TierCode,
  toTier: TierCode,
  toStepSec: number,
  cutoffTs: number,
): Promise<number> {
  const countRow = await db
    .prepare("SELECT COUNT(*) AS cnt FROM analytics_buckets WHERE tier = ? AND bucket_ts < ?")
    .bind(fromTier, cutoffTs)
    .first<{ cnt: number }>();
  const rowCount = Number(countRow?.cnt ?? 0);
  if (rowCount === 0) return 0;

  await db.batch([
    db
      .prepare(
        "INSERT INTO analytics_buckets (tier, dimension, bucket_ts, metric, dim_key, count) " +
          "SELECT ?, dimension, (bucket_ts / ?) * ?, metric, dim_key, SUM(count) " +
          "FROM analytics_buckets WHERE tier = ? AND bucket_ts < ? " +
          "GROUP BY dimension, (bucket_ts / ?) * ?, metric, dim_key " +
          "ON CONFLICT(tier, dimension, bucket_ts, metric, dim_key) DO UPDATE SET count = analytics_buckets.count + excluded.count",
      )
      .bind(toTier, toStepSec, toStepSec, fromTier, cutoffTs, toStepSec, toStepSec),
    db
      .prepare("DELETE FROM analytics_buckets WHERE tier = ? AND bucket_ts < ?")
      .bind(fromTier, cutoffTs),
  ]);

  return rowCount;
}

async function foldBucketCardinality(
  db: D1Database,
  tier: TierCode,
  dimension: number,
  cap: number,
): Promise<number> {
  const overBuckets = await db
    .prepare(
      "SELECT bucket_ts, metric, COUNT(*) AS cnt FROM analytics_buckets " +
        "WHERE tier = ? AND dimension = ? AND dim_key != ? " +
        "GROUP BY bucket_ts, metric HAVING cnt > ? LIMIT 40",
    )
    .bind(tier, dimension, OTHER_KEY, cap)
    .all<{ bucket_ts: number; metric: number; cnt: number }>();

  let foldedTotal = 0;
  for (const bucket of overBuckets.results ?? []) {
    const tailRows = await db
      .prepare(
        "SELECT dim_key, count FROM analytics_buckets " +
          "WHERE tier = ? AND dimension = ? AND bucket_ts = ? AND metric = ? AND dim_key != ? " +
          "ORDER BY count DESC, dim_key ASC LIMIT -1 OFFSET ?",
      )
      .bind(tier, dimension, bucket.bucket_ts, bucket.metric, OTHER_KEY, cap)
      .all<{ dim_key: string; count: number }>();

    const rows = tailRows.results ?? [];
    if (rows.length === 0) continue;

    let tailSum = 0;
    for (const row of rows) {
      tailSum += Number(row.count ?? 0);
    }

    const keys = rows.map((r) => r.dim_key);
    const placeholders = keys.map(() => "?").join(", ");
    await db.batch([
      db
        .prepare(
          "INSERT INTO analytics_buckets (tier, dimension, bucket_ts, metric, dim_key, count) VALUES (?, ?, ?, ?, ?, ?) " +
            "ON CONFLICT(tier, dimension, bucket_ts, metric, dim_key) DO UPDATE SET count = analytics_buckets.count + excluded.count",
        )
        .bind(tier, dimension, bucket.bucket_ts, bucket.metric, OTHER_KEY, tailSum),
      db
        .prepare(
          `DELETE FROM analytics_buckets WHERE tier = ? AND dimension = ? AND bucket_ts = ? AND metric = ? AND dim_key IN (${placeholders})`,
        )
        .bind(tier, dimension, bucket.bucket_ts, bucket.metric, ...keys),
    ]);

    foldedTotal += rows.length;
  }

  return foldedTotal;
}

export async function compactAnalyticsBuckets(
  db: D1Database,
  options?: { nowSec?: number },
): Promise<AnalyticsCompactResponseDTO> {
  const nowSec = options?.nowSec ?? Math.floor(Date.now() / 1000);
  const cutoff5m = floorToStep(nowSec - RETENTION_5M_SEC, 3600);
  const cutoff1h = floorToStep(nowSec - RETENTION_1H_SEC, 86400);
  const cutoff1d = floorToStep(nowSec - RETENTION_1D_SEC, 86400);

  let rolled5mTo1h = 0;
  let rolled1hTo1d = 0;
  let prunedExpired = 0;
  let foldedTailRows = 0;
  let prunedOverflowRows = 0;

  try {
    rolled5mTo1h = await rolloverTier(db, TIER.FINE_5M, TIER.HOURLY_1H, 3600, cutoff5m);
    rolled1hTo1d = await rolloverTier(db, TIER.HOURLY_1H, TIER.DAILY_1D, 86400, cutoff1h);

    const expiredCountRow = await db
      .prepare("SELECT COUNT(*) AS cnt FROM analytics_buckets WHERE tier = ? AND bucket_ts < ?")
      .bind(TIER.DAILY_1D, cutoff1d)
      .first<{ cnt: number }>();
    prunedExpired = Number(expiredCountRow?.cnt ?? 0);
    if (prunedExpired > 0) {
      await db
        .prepare("DELETE FROM analytics_buckets WHERE tier = ? AND bucket_ts < ?")
        .bind(TIER.DAILY_1D, cutoff1d)
        .run();
    }

    for (const tier of [TIER.FINE_5M, TIER.HOURLY_1H, TIER.DAILY_1D] as const) {
      foldedTailRows += await foldBucketCardinality(
        db,
        tier,
        DIMENSION.PAGE,
        CARDINALITY_CAP[tier],
      );
      foldedTailRows += await foldBucketCardinality(db, tier, DIMENSION.IP, CARDINALITY_CAP[tier]);
    }

    let stats = await readBucketStorageStats(db);
    if (stats.totalRows > MAX_TOTAL_ROWS) {
      for (const tier of [TIER.FINE_5M, TIER.HOURLY_1H, TIER.DAILY_1D] as const) {
        foldedTailRows += await foldBucketCardinality(db, tier, DIMENSION.IP, TIGHT_IP_CAP);
      }
      stats = await readBucketStorageStats(db);
    }

    if (stats.totalRows > MAX_TOTAL_ROWS) {
      const excess = stats.totalRows - MAX_TOTAL_ROWS;
      const oldIpRows = await db
        .prepare(
          "SELECT bucket_ts, metric, dim_key FROM analytics_buckets " +
            "WHERE tier = ? AND dimension = ? ORDER BY bucket_ts ASC, count ASC LIMIT ?",
        )
        .bind(TIER.DAILY_1D, DIMENSION.IP, excess)
        .all<{ bucket_ts: number; metric: number; dim_key: string }>();
      const targets = oldIpRows.results ?? [];
      if (targets.length > 0) {
        await db.batch(
          targets.map((row) =>
            db
              .prepare(
                "DELETE FROM analytics_buckets WHERE tier = ? AND dimension = ? AND bucket_ts = ? AND metric = ? AND dim_key = ?",
              )
              .bind(TIER.DAILY_1D, DIMENSION.IP, row.bucket_ts, row.metric, row.dim_key),
          ),
        );
        prunedOverflowRows = targets.length;
      }
    }

    const totalPruned = prunedExpired + foldedTailRows + prunedOverflowRows;
    await writeCompactionState(db, {
      lastCompactedAt: new Date(nowSec * 1000).toISOString(),
      lastPrunedRows: totalPruned,
    });

    const storage = await readBucketStorageStats(db);
    return {
      ok: true,
      rolled5mTo1h,
      rolled1hTo1d,
      prunedExpired,
      foldedTailRows,
      prunedOverflowRows,
      storage,
    };
  } catch (error) {
    if (isMissingTableError(error)) {
      const storage = await readBucketStorageStats(db);
      return {
        ok: true,
        rolled5mTo1h: 0,
        rolled1hTo1d: 0,
        prunedExpired: 0,
        foldedTailRows: 0,
        prunedOverflowRows: 0,
        storage,
      };
    }
    throw error;
  }
}

export async function maybeRunOpportunisticCompaction(
  db: D1Database,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<void> {
  const nowMs = nowSec * 1000;
  if (nowMs - lastOpportunisticCheckMs < OPPORTUNISTIC_CHECK_INTERVAL_MS) {
    return;
  }
  lastOpportunisticCheckMs = nowMs;

  try {
    const state = await readCompactionState(db);
    if (state.lastCompactedAt) {
      const lastSec = Math.floor(Date.parse(state.lastCompactedAt) / 1000);
      if (Number.isFinite(lastSec) && nowSec - lastSec < COMPACT_MIN_INTERVAL_SEC) {
        return;
      }
    }
    await compactAnalyticsBuckets(db, { nowSec });
  } catch {
    // Never fail foreground or background requests on opportunistic compaction.
  }
}
