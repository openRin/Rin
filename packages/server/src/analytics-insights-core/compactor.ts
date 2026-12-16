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
} from "./constants.ts";

let lastOpportunisticCheckMs = 0;

function isMissingTableError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes("no such table: analytics_buckets");
}

export function parseCompactionStateJson(rawJson: string | undefined): AnalyticsCompactionState {
  if (!rawJson) {
    return { lastCompactedAt: null, lastPrunedRows: 0 };
  }
  try {
    const parsed = JSON.parse(rawJson) as Partial<AnalyticsCompactionState>;
    return {
      lastCompactedAt: typeof parsed.lastCompactedAt === "string" ? parsed.lastCompactedAt : null,
      lastPrunedRows: typeof parsed.lastPrunedRows === "number" ? parsed.lastPrunedRows : 0,
    };
  } catch {
    return { lastCompactedAt: null, lastPrunedRows: 0 };
  }
}

export function buildStorageStatsFromRows(
  tierRows: ReadonlyArray<{ tier: number; cnt: number }>,
  state: AnalyticsCompactionState,
): AnalyticsStorageStatsDTO {
  let fine5m = 0;
  let hourly1h = 0;
  let daily1d = 0;
  for (const row of tierRows) {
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
}

export async function readCompactionState(db: D1Database): Promise<AnalyticsCompactionState> {
  try {
    const row = await db
      .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
      .bind(SETTING_KEYS.ANALYTICS_INSIGHTS_STATE)
      .first<{ value_json: string }>();
    return parseCompactionStateJson(row?.value_json);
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
  const stateStmt = db
    .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
    .bind(SETTING_KEYS.ANALYTICS_INSIGHTS_STATE);
  const tierStmt = db.prepare("SELECT tier, COUNT(*) AS cnt FROM analytics_buckets GROUP BY tier");

  try {
    const [stateRes, tierRes] = await db.batch([stateStmt, tierStmt]);
    const state = parseCompactionStateJson(
      (stateRes?.results?.[0] as { value_json?: string } | undefined)?.value_json,
    );
    const tierRows = (tierRes?.results ?? []) as Array<{ tier: number; cnt: number }>;
    return buildStorageStatsFromRows(tierRows, state);
  } catch (error) {
    if (isMissingTableError(error)) {
      const state = await readCompactionState(db);
      return buildStorageStatsFromRows([], state);
    }
    throw error;
  }
}

function prepareCardinalityFoldStatements(
  db: D1Database,
  dimensions: readonly number[],
  cap5m: number,
  cap1h: number,
  cap1d: number,
): [D1PreparedStatement, D1PreparedStatement] {
  const dimPlaceholders = dimensions.map(() => "?").join(", ");
  const insertStmt = db
    .prepare(
      `WITH ranked AS (
         SELECT tier, dimension, bucket_ts, metric, count,
                ROW_NUMBER() OVER (PARTITION BY tier, dimension, bucket_ts, metric ORDER BY count DESC, dim_key ASC) AS rn
         FROM analytics_buckets
         WHERE dimension IN (${dimPlaceholders}) AND dim_key != ?
       )
       INSERT INTO analytics_buckets (tier, dimension, bucket_ts, metric, dim_key, count)
       SELECT tier, dimension, bucket_ts, metric, ?, SUM(count)
       FROM ranked
       WHERE rn > CASE tier WHEN 0 THEN ? WHEN 1 THEN ? ELSE ? END
       GROUP BY tier, dimension, bucket_ts, metric
       ON CONFLICT(tier, dimension, bucket_ts, metric, dim_key) DO UPDATE SET count = analytics_buckets.count + excluded.count`,
    )
    .bind(...dimensions, OTHER_KEY, OTHER_KEY, cap5m, cap1h, cap1d);

  const deleteStmt = db
    .prepare(
      `WITH ranked AS (
         SELECT rowid, tier,
                ROW_NUMBER() OVER (PARTITION BY tier, dimension, bucket_ts, metric ORDER BY count DESC, dim_key ASC) AS rn
         FROM analytics_buckets
         WHERE dimension IN (${dimPlaceholders}) AND dim_key != ?
       )
       DELETE FROM analytics_buckets
       WHERE rowid IN (
         SELECT rowid FROM ranked WHERE rn > CASE tier WHEN 0 THEN ? WHEN 1 THEN ? ELSE ? END
       )`,
    )
    .bind(...dimensions, OTHER_KEY, cap5m, cap1h, cap1d);

  return [insertStmt, deleteStmt];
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
    const [foldInsertStmt, foldDeleteStmt] = prepareCardinalityFoldStatements(
      db,
      [DIMENSION.PAGE, DIMENSION.IP],
      CARDINALITY_CAP[TIER.FINE_5M],
      CARDINALITY_CAP[TIER.HOURLY_1H],
      CARDINALITY_CAP[TIER.DAILY_1D],
    );

    const batch1Results = await db.batch([
      db
        .prepare(
          "INSERT INTO analytics_buckets (tier, dimension, bucket_ts, metric, dim_key, count) " +
            "SELECT ?, dimension, (bucket_ts / 3600) * 3600, metric, dim_key, SUM(count) " +
            "FROM analytics_buckets WHERE tier = ? AND bucket_ts < ? " +
            "GROUP BY dimension, (bucket_ts / 3600) * 3600, metric, dim_key " +
            "ON CONFLICT(tier, dimension, bucket_ts, metric, dim_key) DO UPDATE SET count = analytics_buckets.count + excluded.count",
        )
        .bind(TIER.HOURLY_1H, TIER.FINE_5M, cutoff5m),
      db
        .prepare("DELETE FROM analytics_buckets WHERE tier = ? AND bucket_ts < ?")
        .bind(TIER.FINE_5M, cutoff5m),
      db
        .prepare(
          "INSERT INTO analytics_buckets (tier, dimension, bucket_ts, metric, dim_key, count) " +
            "SELECT ?, dimension, (bucket_ts / 86400) * 86400, metric, dim_key, SUM(count) " +
            "FROM analytics_buckets WHERE tier = ? AND bucket_ts < ? " +
            "GROUP BY dimension, (bucket_ts / 86400) * 86400, metric, dim_key " +
            "ON CONFLICT(tier, dimension, bucket_ts, metric, dim_key) DO UPDATE SET count = analytics_buckets.count + excluded.count",
        )
        .bind(TIER.DAILY_1D, TIER.HOURLY_1H, cutoff1h),
      db
        .prepare("DELETE FROM analytics_buckets WHERE tier = ? AND bucket_ts < ?")
        .bind(TIER.HOURLY_1H, cutoff1h),
      db
        .prepare("DELETE FROM analytics_buckets WHERE tier = ? AND bucket_ts < ?")
        .bind(TIER.DAILY_1D, cutoff1d),
      foldInsertStmt,
      foldDeleteStmt,
      db.prepare("SELECT tier, COUNT(*) AS cnt FROM analytics_buckets GROUP BY tier"),
    ]);

    rolled5mTo1h = Number(batch1Results[1]?.meta?.changes ?? 0);
    rolled1hTo1d = Number(batch1Results[3]?.meta?.changes ?? 0);
    prunedExpired = Number(batch1Results[4]?.meta?.changes ?? 0);
    foldedTailRows = Number(batch1Results[6]?.meta?.changes ?? 0);

    let tierRows = (batch1Results[7]?.results ?? []) as Array<{ tier: number; cnt: number }>;
    let totalRows = tierRows.reduce((sum, r) => sum + Number(r.cnt ?? 0), 0);

    if (totalRows > MAX_TOTAL_ROWS) {
      const [tightInsertStmt, tightDeleteStmt] = prepareCardinalityFoldStatements(
        db,
        [DIMENSION.IP],
        TIGHT_IP_CAP,
        TIGHT_IP_CAP,
        TIGHT_IP_CAP,
      );
      const excess = totalRows - MAX_TOTAL_ROWS;
      const overflowRes = await db.batch([
        tightInsertStmt,
        tightDeleteStmt,
        db
          .prepare(
            "DELETE FROM analytics_buckets WHERE rowid IN (" +
              "SELECT rowid FROM analytics_buckets WHERE tier = ? AND dimension = ? ORDER BY bucket_ts ASC, count ASC LIMIT ?" +
              ")",
          )
          .bind(TIER.DAILY_1D, DIMENSION.IP, excess),
        db.prepare("SELECT tier, COUNT(*) AS cnt FROM analytics_buckets GROUP BY tier"),
      ]);
      foldedTailRows += Number(overflowRes[1]?.meta?.changes ?? 0);
      prunedOverflowRows = Number(overflowRes[2]?.meta?.changes ?? 0);
      tierRows = (overflowRes[3]?.results ?? []) as Array<{ tier: number; cnt: number }>;
      totalRows = tierRows.reduce((sum, r) => sum + Number(r.cnt ?? 0), 0);
    }

    const totalPruned = prunedExpired + foldedTailRows + prunedOverflowRows;
    const nextState: AnalyticsCompactionState = {
      lastCompactedAt: new Date(nowSec * 1000).toISOString(),
      lastPrunedRows: totalPruned,
    };
    await writeCompactionState(db, nextState);

    const storage = buildStorageStatsFromRows(tierRows, nextState);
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
