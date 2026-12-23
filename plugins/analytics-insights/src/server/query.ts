import type {
  AnalyticsGranularity,
  AnalyticsGroupBy,
  AnalyticsTimeseriesResponseDTO,
} from "@openrin/blog-core/contracts";
import { BLOG_SETTING_KEYS } from "@openrin/blog-core/contracts";
import type { RinEnv } from "@openrin/server";
import { resolveMirrorBucket } from "@openrin/server/bindings";
import { AppError } from "@openrin/server/errors";
import { decodeRollupDimension } from "../core/codec.ts";
import {
  buildStorageStatsFromTierCounts,
  isMissingTableError,
  parseCompactionStateJson,
  readBucketStorageStats,
  SAFE_COMPACTED_ID_SQL,
} from "../core/compactor-stats.ts";
import {
  computeRetentionCutoffs,
  floorToStep,
  GRANULARITY_SECONDS,
  GROUP_BY_DIMENSION,
  MAX_QUERY_BUCKETS,
  METRIC,
  OTHER_KEY,
} from "../core/constants.ts";
import { normalizeRefererKey } from "../core/referer.ts";
import { readUncompactedSpooledEvents } from "../core/spool.ts";
import {
  buildMetricChart,
  type ChartBucketRow,
  collectTopPageKeysForTitles,
  resolvePageTitles,
} from "./query-chart.ts";

interface MetricRollupRow {
  bucket_ts: number;
  visits: number;
  comments: number;
}

interface PayloadRollupRow {
  bucket_ts: number;
  payload: unknown;
}

function chooseBucketSeconds(
  startAt: number,
  endAt: number,
  granularity: AnalyticsGranularity,
  nowSec: number,
): number {
  const span = endAt - startAt;
  let step: number;
  if (granularity === "auto") {
    step = span <= 6 * 3600 ? 300 : span <= 7 * 86400 ? 3600 : span <= 30 * 86400 ? 21600 : 86400;
  } else {
    step = GRANULARITY_SECONDS[granularity];
  }

  const { cutoff5m, cutoff1h } = computeRetentionCutoffs(nowSec);
  if (startAt < cutoff1h && step < 86400) step = 86400;
  else if (startAt < cutoff5m && step < 3600) step = 3600;

  for (const candidate of [300, 3600, 21600, 86400]) {
    if (candidate < step) continue;
    const first = floorToStep(startAt, candidate);
    const last = floorToStep(Math.max(startAt, endAt - 1), candidate);
    if (Math.floor((last - first) / candidate) + 1 <= MAX_QUERY_BUCKETS) {
      return candidate;
    }
  }
  return 86400;
}

function secondsToGranularityLabel(seconds: number): AnalyticsGranularity {
  if (seconds <= 300) return "5m";
  if (seconds <= 3600) return "1h";
  if (seconds <= 21600) return "6h";
  return "1d";
}

async function resolveDictIds(
  db: D1Database,
  ids: readonly number[],
): Promise<Map<number, string>> {
  const map = new Map<number, string>();
  if (ids.length === 0) return map;
  const stmts: D1PreparedStatement[] = [];
  for (let i = 0; i < ids.length; i += 80) {
    const chunk = ids.slice(i, i + 80);
    const placeholders = chunk.map(() => "?").join(", ");
    stmts.push(
      db.prepare(`SELECT id, val FROM analytics_dict WHERE id IN (${placeholders})`).bind(...chunk),
    );
  }
  const results = await db.batch(stmts);
  for (const res of results) {
    for (const row of (res?.results ?? []) as Array<{ id: number; val: string }>) {
      map.set(Number(row.id), String(row.val));
    }
  }
  return map;
}

function dimensionExprForGroupBy(groupBy: AnalyticsGroupBy): string {
  if (groupBy === "page") return "path";
  if (groupBy === "referer") return "referer";
  if (groupBy === "region") return "region";
  if (groupBy === "ip") return "ip";
  return "'all'";
}

export async function queryAnalyticsTimeseries(
  db: D1Database,
  params: {
    startAt: number;
    endAt: number;
    granularity: AnalyticsGranularity;
    groupBy: AnalyticsGroupBy;
    nowSec?: number;
    env?: RinEnv;
  },
): Promise<AnalyticsTimeseriesResponseDTO> {
  const { startAt, endAt, granularity, groupBy } = params;
  if (!Number.isFinite(startAt) || !Number.isFinite(endAt) || endAt <= startAt) {
    throw new AppError("BAD_REQUEST", 400, "analytics.invalidTimeRange");
  }
  if (endAt - startAt > 366 * 86400) {
    throw new AppError("BAD_REQUEST", 400, "analytics.invalidTimeRange");
  }

  const nowSec = params.nowSec ?? Math.floor(Date.now() / 1000);
  const bucketSeconds = chooseBucketSeconds(startAt, endAt, granularity, nowSec);
  const firstSlot = floorToStep(startAt, bucketSeconds);
  const lastSlot = floorToStep(Math.max(startAt, endAt - 1), bucketSeconds);

  const timestamps: number[] = [];
  for (let ts = firstSlot; ts <= lastSlot; ts += bucketSeconds) timestamps.push(ts);

  const dimension = GROUP_BY_DIMENSION[groupBy];
  const windowEnd = lastSlot + bucketSeconds;
  const rows: ChartBucketRow[] = [];
  let storage: ReturnType<typeof buildStorageStatsFromTierCounts>;
  let legacyMigrated = false;
  let pendingDeleteSpoolKeys: string[] = [];

  try {
    const rollupStmt =
      groupBy === "metric"
        ? db
            .prepare(
              "SELECT bucket_ts, visits, comments FROM analytics_rollups " +
                "WHERE tier IN (0, 1, 2) AND bucket_ts >= ? AND bucket_ts < ?",
            )
            .bind(firstSlot, windowEnd)
        : db
            .prepare(
              "SELECT bucket_ts, payload FROM analytics_rollups " +
                "WHERE tier IN (0, 1, 2) AND bucket_ts >= ? AND bucket_ts < ?",
            )
            .bind(firstSlot, windowEnd);

    const dimExpr = dimensionExprForGroupBy(groupBy);
    const tailStmt = db
      .prepare(
        `SELECT (CAST(ts AS INTEGER) / CAST(? AS INTEGER)) * CAST(? AS INTEGER) AS slot_ts, metric, ${dimExpr} AS dim_key, COUNT(*) AS total ` +
          "FROM analytics_events " +
          `WHERE id > ${SAFE_COMPACTED_ID_SQL} ` +
          "AND ts >= ? AND ts < ? " +
          "GROUP BY slot_ts, metric, dim_key",
      )
      .bind(
        bucketSeconds,
        bucketSeconds,
        BLOG_SETTING_KEYS.ANALYTICS_INSIGHTS_STATE,
        firstSlot,
        windowEnd,
      );

    const stateStmt = db
      .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
      .bind(BLOG_SETTING_KEYS.ANALYTICS_INSIGHTS_STATE);

    const [rollupRes, tailRes, stateRes] = await db.batch([rollupStmt, tailStmt, stateStmt]);
    const state = parseCompactionStateJson(
      (stateRes?.results?.[0] as { value_json?: string } | undefined)?.value_json,
    );
    legacyMigrated = Boolean(state.legacyMigrated);
    pendingDeleteSpoolKeys = state.pendingDeleteSpoolKeys ?? [];
    storage = buildStorageStatsFromTierCounts(
      state.tierCounts ?? { fine5m: 0, hourly1h: 0, daily1d: 0 },
      state,
    );

    if (groupBy === "metric") {
      for (const r of (rollupRes?.results ?? []) as MetricRollupRow[]) {
        const ts = Number(r.bucket_ts);
        if (Number(r.visits ?? 0) > 0) {
          rows.push({ slot_ts: ts, metric: METRIC.VISIT, dim_key: "all", total: Number(r.visits) });
        }
        if (Number(r.comments ?? 0) > 0) {
          rows.push({
            slot_ts: ts,
            metric: METRIC.COMMENT,
            dim_key: "all",
            total: Number(r.comments),
          });
        }
      }
    } else {
      const decoded: Array<{ slot_ts: number; metric: number; keyId: number; total: number }> = [];
      const keyIds = new Set<number>();
      for (const r of (rollupRes?.results ?? []) as PayloadRollupRow[]) {
        const ts = Number(r.bucket_ts);
        decodeRollupDimension(r.payload, dimension, (metric, keyId, count) => {
          decoded.push({ slot_ts: ts, metric, keyId, total: count });
          if (keyId > 0) keyIds.add(keyId);
        });
      }
      const dictMap = await resolveDictIds(db, [...keyIds]);
      for (const item of decoded) {
        const dimKey = item.keyId === 0 ? OTHER_KEY : dictMap.get(item.keyId);
        if (dimKey)
          rows.push({
            slot_ts: item.slot_ts,
            metric: item.metric,
            dim_key: dimKey,
            total: item.total,
          });
      }
    }

    for (const r of (tailRes?.results ?? []) as ChartBucketRow[]) {
      const rawKey = String(r.dim_key ?? "");
      rows.push({
        slot_ts: Number(r.slot_ts),
        metric: Number(r.metric),
        dim_key: groupBy === "referer" ? normalizeRefererKey(rawKey) : rawKey,
        total: Number(r.total ?? 0),
      });
    }
  } catch (error) {
    if (!isMissingTableError(error)) throw error;
    storage = await readBucketStorageStats(db);
  }

  if (!legacyMigrated) {
    try {
      const legacyRes = await db
        .prepare(
          "SELECT (CAST(bucket_ts AS INTEGER) / CAST(? AS INTEGER)) * CAST(? AS INTEGER) AS slot_ts, metric, dim_key, SUM(count) AS total " +
            "FROM analytics_buckets " +
            "WHERE tier IN (0, 1, 2) AND dimension = ? AND bucket_ts >= ? AND bucket_ts < ? " +
            "GROUP BY slot_ts, metric, dim_key",
        )
        .bind(bucketSeconds, bucketSeconds, dimension, firstSlot, windowEnd)
        .all<ChartBucketRow>();
      for (const r of legacyRes.results ?? []) {
        rows.push({
          slot_ts: Number(r.slot_ts),
          metric: Number(r.metric),
          dim_key: String(r.dim_key),
          total: Number(r.total ?? 0),
        });
      }
    } catch (error) {
      if (!isMissingTableError(error)) throw error;
    }
  }

  // Fold uncompacted R2 spool events into chart rows (ring buffer excluded to avoid double-counting rollups).
  const mirrorBucket = params.env ? resolveMirrorBucket(params.env)?.bucket : undefined;
  if (mirrorBucket) {
    try {
      const excludeKeys = pendingDeleteSpoolKeys.length
        ? new Set(pendingDeleteSpoolKeys)
        : undefined;
      const spooled = await readUncompactedSpooledEvents(mirrorBucket, 50, excludeKeys);
      const spoolAgg = new Map<string, ChartBucketRow>();
      for (const ev of spooled) {
        if (ev.ts < firstSlot || ev.ts >= windowEnd) continue;
        const slotTs = Math.floor(ev.ts / bucketSeconds) * bucketSeconds;
        let dimKey = "all";
        if (groupBy === "page") dimKey = ev.path;
        else if (groupBy === "region") dimKey = ev.region || "unknown";
        else if (groupBy === "ip") dimKey = ev.ip || "unknown";
        else if (groupBy === "referer") dimKey = normalizeRefererKey(ev.referer);
        const mapKey = `${slotTs}\0${ev.metric}\0${dimKey}`;
        const existing = spoolAgg.get(mapKey);
        if (existing) {
          existing.total += 1;
        } else {
          spoolAgg.set(mapKey, { slot_ts: slotTs, metric: ev.metric, dim_key: dimKey, total: 1 });
        }
      }
      for (const aggRow of spoolAgg.values()) rows.push(aggRow);
    } catch (err) {
      console.warn("[analytics-insights] Failed reading R2 spool for timeseries:", err);
    }
  }

  const titleMap =
    groupBy === "page"
      ? await resolvePageTitles(db, collectTopPageKeysForTitles(rows))
      : new Map<string, string>();

  return {
    startAt,
    endAt,
    bucketSeconds,
    granularity: secondsToGranularityLabel(bucketSeconds),
    groupBy,
    timestamps,
    visits: buildMetricChart(rows, METRIC.VISIT, timestamps, bucketSeconds, groupBy, titleMap),
    comments: buildMetricChart(rows, METRIC.COMMENT, timestamps, bucketSeconds, groupBy, titleMap),
    storage,
  };
}
