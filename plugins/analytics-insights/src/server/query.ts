import type {
  AnalyticsGranularity,
  AnalyticsGroupBy,
  AnalyticsMetricChartDTO,
  AnalyticsSeriesDTO,
  AnalyticsTimeseriesResponseDTO,
} from "@openrin/blog-core/contracts";
import { BLOG_SETTING_KEYS, matchEntryPermalinkPath } from "@openrin/blog-core/contracts";
import { AppError } from "@openrin/server/errors";
import {
  buildStorageStatsFromTierCounts,
  parseCompactionStateJson,
  readBucketStorageStats,
} from "../core/compactor-stats.ts";
import {
  floorToStep,
  GRANULARITY_SECONDS,
  GROUP_BY_DIMENSION,
  MAX_QUERY_BUCKETS,
  MAX_SERIES_PER_CHART,
  METRIC,
  OTHER_KEY,
  RETENTION_1H_SEC,
  RETENTION_5M_SEC,
} from "../core/constants.ts";

interface BucketRow {
  slot_ts: number;
  metric: number;
  dim_key: string;
  total: number;
}

interface EntryTitleRow {
  slug: string;
  title: string;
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

  // Clamp up to compacted tier resolution when querying older windows
  const cutoff5m = floorToStep(nowSec - RETENTION_5M_SEC, 3600);
  const cutoff1h = floorToStep(nowSec - RETENTION_1H_SEC, 86400);
  if (startAt < cutoff1h && step < 86400) {
    step = 86400;
  } else if (startAt < cutoff5m && step < 3600) {
    step = 3600;
  }

  const orderedSteps = [300, 3600, 21600, 86400];
  for (const candidate of orderedSteps) {
    if (candidate < step) continue;
    const first = floorToStep(startAt, candidate);
    const last = floorToStep(Math.max(startAt, endAt - 1), candidate);
    const count = Math.floor((last - first) / candidate) + 1;
    if (count <= MAX_QUERY_BUCKETS) {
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

function extractSlugFromPath(path: string): string | null {
  return matchEntryPermalinkPath(path)?.lookup ?? null;
}

async function resolvePageTitles(db: D1Database, paths: string[]): Promise<Map<string, string>> {
  const slugs = new Set<string>();
  for (const path of paths) {
    if (path === OTHER_KEY) continue;
    const slug = extractSlugFromPath(path);
    if (slug) slugs.add(slug);
  }
  if (slugs.size === 0) return new Map();

  const list = [...slugs].slice(0, 60);
  const placeholders = list.map(() => "?").join(", ");
  try {
    const res = await db
      .prepare(
        `SELECT e.slug, COALESCE((SELECT t.title FROM entry_translations t WHERE t.entry_id = e.id ORDER BY t.sort_order ASC, t.id ASC LIMIT 1), e.slug) AS title ` +
          `FROM entries e WHERE e.slug IN (${placeholders})`,
      )
      .bind(...list)
      .all<EntryTitleRow>();

    const map = new Map<string, string>();
    for (const row of res.results ?? []) {
      map.set(row.slug, row.title);
    }
    return map;
  } catch {
    return new Map();
  }
}

function buildMetricChart(
  rows: readonly BucketRow[],
  metricCode: number,
  timestamps: readonly number[],
  bucketSeconds: number,
  groupBy: AnalyticsGroupBy,
  titleMap: ReadonlyMap<string, string>,
): AnalyticsMetricChartDTO {
  const indexByTs = new Map<number, number>();
  for (let idx = 0; idx < timestamps.length; idx++) {
    const ts = timestamps[idx];
    if (ts !== undefined) indexByTs.set(ts, idx);
  }

  const totalsByKey = new Map<string, number>();
  const seriesValues = new Map<string, number[]>();

  for (const row of rows) {
    if (row.metric !== metricCode) continue;
    const rawSlotTs = Number(row.slot_ts);
    if (!Number.isFinite(rawSlotTs)) continue;
    const slotTs = floorToStep(Math.floor(rawSlotTs), bucketSeconds);
    const idx = indexByTs.get(slotTs);
    if (idx === undefined) continue;
    const val = Number(row.total ?? 0);
    if (val <= 0) continue;

    totalsByKey.set(row.dim_key, (totalsByKey.get(row.dim_key) ?? 0) + val);
    let arr = seriesValues.get(row.dim_key);
    if (!arr) {
      arr = new Array<number>(timestamps.length).fill(0);
      seriesValues.set(row.dim_key, arr);
    }
    arr[idx] = (arr[idx] ?? 0) + val;
  }

  let grandTotal = 0;
  for (const total of totalsByKey.values()) {
    grandTotal += total;
  }

  const sortedKeys = [...totalsByKey.entries()]
    .filter(([key]) => key !== OTHER_KEY)
    .sort((a, b) => b[1] - a[1]);

  const topKeys = sortedKeys.slice(0, MAX_SERIES_PER_CHART);
  const tailKeys = sortedKeys.slice(MAX_SERIES_PER_CHART);

  const series: AnalyticsSeriesDTO[] = topKeys.map(([key, total]) => {
    let label = key;
    let sublabel: string | undefined;
    if (groupBy === "metric") {
      label = metricCode === METRIC.VISIT ? "visits" : "comments";
    } else if (groupBy === "page") {
      const slug = extractSlugFromPath(key);
      const title = slug ? titleMap.get(slug) : undefined;
      if (title) {
        label = title;
        sublabel = key;
      }
    }
    return {
      id: key,
      label,
      ...(sublabel ? { sublabel } : {}),
      total,
      values: seriesValues.get(key) ?? new Array<number>(timestamps.length).fill(0),
    };
  });

  const existingOtherTotal = totalsByKey.get(OTHER_KEY) ?? 0;
  if (existingOtherTotal > 0 || tailKeys.length > 0) {
    const otherValues = new Array<number>(timestamps.length).fill(0);
    let otherTotal = existingOtherTotal;
    const existingOtherArr = seriesValues.get(OTHER_KEY);
    if (existingOtherArr) {
      for (let i = 0; i < timestamps.length; i++) {
        otherValues[i] = (otherValues[i] ?? 0) + (existingOtherArr[i] ?? 0);
      }
    }
    for (const [tailKey, tailTotal] of tailKeys) {
      otherTotal += tailTotal;
      const tailArr = seriesValues.get(tailKey);
      if (tailArr) {
        for (let i = 0; i < timestamps.length; i++) {
          otherValues[i] = (otherValues[i] ?? 0) + (tailArr[i] ?? 0);
        }
      }
    }
    series.push({
      id: OTHER_KEY,
      label: OTHER_KEY,
      total: otherTotal,
      values: otherValues,
      isOther: true,
    });
  }

  return { total: grandTotal, series };
}

function collectTopPageKeysForTitles(rows: readonly BucketRow[]): string[] {
  const visitTotals = new Map<string, number>();
  const commentTotals = new Map<string, number>();
  for (const row of rows) {
    if (row.dim_key === OTHER_KEY) continue;
    const val = Number(row.total ?? 0);
    if (val <= 0) continue;
    const map = row.metric === METRIC.VISIT ? visitTotals : commentTotals;
    map.set(row.dim_key, (map.get(row.dim_key) ?? 0) + val);
  }
  const topKeys = new Set<string>();
  for (const map of [visitTotals, commentTotals]) {
    const ranked = [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, MAX_SERIES_PER_CHART);
    for (const [key] of ranked) topKeys.add(key);
  }
  return [...topKeys];
}

export async function queryAnalyticsTimeseries(
  db: D1Database,
  params: {
    startAt: number;
    endAt: number;
    granularity: AnalyticsGranularity;
    groupBy: AnalyticsGroupBy;
    nowSec?: number;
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
  for (let ts = firstSlot; ts <= lastSlot; ts += bucketSeconds) {
    timestamps.push(ts);
  }

  const dimension = GROUP_BY_DIMENSION[groupBy];
  let rows: BucketRow[] = [];
  let storage: ReturnType<typeof buildStorageStatsFromTierCounts>;
  try {
    const [tsRes, stateRes] = await db.batch([
      db
        .prepare(
          "SELECT (CAST(bucket_ts AS INTEGER) / CAST(? AS INTEGER)) * CAST(? AS INTEGER) AS slot_ts, metric, dim_key, SUM(count) AS total " +
            "FROM analytics_buckets " +
            "WHERE tier IN (0, 1, 2) AND dimension = ? AND bucket_ts >= ? AND bucket_ts < ? " +
            "GROUP BY slot_ts, metric, dim_key",
        )
        .bind(bucketSeconds, bucketSeconds, dimension, firstSlot, lastSlot + bucketSeconds),
      db
        .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
        .bind(BLOG_SETTING_KEYS.ANALYTICS_INSIGHTS_STATE),
    ]);
    rows = (tsRes?.results ?? []) as BucketRow[];
    const state = parseCompactionStateJson(
      (stateRes?.results?.[0] as { value_json?: string } | undefined)?.value_json,
    );
    storage = buildStorageStatsFromTierCounts(
      state.tierCounts ?? { fine5m: 0, hourly1h: 0, daily1d: 0 },
      state,
    );
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (!msg.includes("no such table: analytics_buckets")) {
      throw error;
    }
    storage = await readBucketStorageStats(db);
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
