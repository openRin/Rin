import type {
  AnalyticsGroupBy,
  AnalyticsMetricChartDTO,
  AnalyticsSeriesDTO,
} from "@openrin/blog-core/contracts";
import { matchEntryPermalinkPath } from "@openrin/blog-core/contracts";
import { floorToStep, MAX_SERIES_PER_CHART, METRIC, OTHER_KEY } from "../core/constants.ts";

export interface ChartBucketRow {
  slot_ts: number;
  metric: number;
  dim_key: string;
  total: number;
}

interface EntryTitleRow {
  slug: string;
  title: string;
}

export function extractSlugFromPath(path: string): string | null {
  return matchEntryPermalinkPath(path)?.lookup ?? null;
}

export async function resolvePageTitles(
  db: D1Database,
  paths: readonly string[],
): Promise<Map<string, string>> {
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

export function collectTopPageKeysForTitles(rows: readonly ChartBucketRow[]): string[] {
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

export function buildMetricChart(
  rows: readonly ChartBucketRow[],
  metricCode: number,
  timestamps: readonly number[],
  bucketSeconds: number,
  groupBy: AnalyticsGroupBy,
  titleMap: ReadonlyMap<string, string>,
): AnalyticsMetricChartDTO {
  const indexByTs = new Map<number, number>();
  for (let idx = 0; idx < timestamps.length; idx += 1) {
    const ts = timestamps[idx];
    if (ts !== undefined) indexByTs.set(ts, idx);
  }

  const totalsByKey = new Map<string, number>();
  const seriesValues = new Map<string, number[]>();

  for (const row of rows) {
    if (row.metric !== metricCode) continue;
    const rawTs = Number(row.slot_ts);
    const val = Number(row.total ?? 0);
    if (!Number.isFinite(rawTs) || val <= 0) continue;
    const idx = indexByTs.get(floorToStep(Math.floor(rawTs), bucketSeconds));
    if (idx === undefined) continue;
    totalsByKey.set(row.dim_key, (totalsByKey.get(row.dim_key) ?? 0) + val);
    let arr = seriesValues.get(row.dim_key);
    if (!arr) {
      arr = new Array<number>(timestamps.length).fill(0);
      seriesValues.set(row.dim_key, arr);
    }
    arr[idx] = (arr[idx] ?? 0) + val;
  }

  let grandTotal = 0;
  for (const total of totalsByKey.values()) grandTotal += total;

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
      for (let i = 0; i < timestamps.length; i += 1) {
        otherValues[i] = (otherValues[i] ?? 0) + (existingOtherArr[i] ?? 0);
      }
    }
    for (const [tailKey, tailTotal] of tailKeys) {
      otherTotal += tailTotal;
      const tailArr = seriesValues.get(tailKey);
      if (tailArr) {
        for (let i = 0; i < timestamps.length; i += 1) {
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
