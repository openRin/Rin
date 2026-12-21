import { collectPayloadDictIds, makeSectionTag, type RollupSectionMap } from "./codec.ts";
import {
  DIMENSION,
  floorToStep,
  METRIC,
  OTHER_KEY,
  TIER,
  TIER_STEP,
  type TierCode,
} from "./constants.ts";

export interface DictKeyEntry {
  dim: number;
  val: string;
}

export interface LegacyBucketRow {
  rowid: number;
  tier: number;
  dimension: number;
  bucket_ts: number;
  metric: number;
  dim_key: string;
  count: number;
}

export interface PendingBucketDelta {
  tier: TierCode;
  bucketTs: number;
  visits: number;
  comments: number;
  stringCounts: Map<string, number>;
  otherCounts: Map<number, number>;
  sectionDeltas: RollupSectionMap;
}

export interface LegacyDrainResult {
  deltas: Map<string, PendingBucketDelta>;
  deleteStatements: D1PreparedStatement[];
  migratedAll: boolean;
  drainedRows: number;
  expiredRows: number;
}

export function dictLookupKey(dim: number, val: string): string {
  return `${dim}\0${val}`;
}

export function bucketMapKey(tier: number, bucketTs: number): string {
  return `${tier}:${bucketTs}`;
}

export function getOrCreateDelta(
  deltas: Map<string, PendingBucketDelta>,
  tier: TierCode,
  bucketTs: number,
): PendingBucketDelta {
  const key = bucketMapKey(tier, bucketTs);
  let delta = deltas.get(key);
  if (!delta) {
    delta = {
      tier,
      bucketTs,
      visits: 0,
      comments: 0,
      stringCounts: new Map(),
      otherCounts: new Map(),
      sectionDeltas: new Map(),
    };
    deltas.set(key, delta);
  }
  return delta;
}

export function addStringCountToDelta(
  delta: PendingBucketDelta,
  dimension: number,
  metric: number,
  rawVal: string,
  count: number,
): void {
  if (count <= 0) return;
  const tag = makeSectionTag(dimension, metric);
  if (rawVal === OTHER_KEY) {
    delta.otherCounts.set(tag, (delta.otherCounts.get(tag) ?? 0) + count);
    return;
  }
  const mapKey = `${tag}\0${rawVal}`;
  delta.stringCounts.set(mapKey, (delta.stringCounts.get(mapKey) ?? 0) + count);
}

export function resolveTargetTierAndBucket(
  rawTs: number,
  cutoff5m: number,
  cutoff1h: number,
  cutoff1d: number,
): { tier: TierCode; bucketTs: number } | null {
  const ts = Math.floor(rawTs);
  if (ts < cutoff1d) return null;
  if (ts < cutoff1h)
    return { tier: TIER.DAILY_1D, bucketTs: floorToStep(ts, TIER_STEP[TIER.DAILY_1D]) };
  if (ts < cutoff5m)
    return { tier: TIER.HOURLY_1H, bucketTs: floorToStep(ts, TIER_STEP[TIER.HOURLY_1H]) };
  return { tier: TIER.FINE_5M, bucketTs: floorToStep(ts, TIER_STEP[TIER.FINE_5M]) };
}

export async function internDictKeys(
  db: D1Database,
  keys: readonly DictKeyEntry[],
): Promise<Map<string, number>> {
  const uniqueMap = new Map<string, DictKeyEntry>();
  for (const item of keys) {
    if (!item.val || item.val === OTHER_KEY) continue;
    const k = dictLookupKey(item.dim, item.val);
    if (!uniqueMap.has(k)) uniqueMap.set(k, item);
  }
  const unique = [...uniqueMap.values()];
  const result = new Map<string, number>();
  if (unique.length === 0) return result;

  const insertStmts: D1PreparedStatement[] = [];
  for (let i = 0; i < unique.length; i += 40) {
    const chunk = unique.slice(i, i + 40);
    const placeholders = chunk.map(() => "(?, ?)").join(", ");
    const params: Array<number | string> = [];
    for (const pair of chunk) params.push(pair.dim, pair.val);
    insertStmts.push(
      db
        .prepare(`INSERT OR IGNORE INTO analytics_dict (dim, val) VALUES ${placeholders}`)
        .bind(...params),
    );
  }
  for (let i = 0; i < insertStmts.length; i += 50) {
    await db.batch(insertStmts.slice(i, i + 50));
  }

  const byDim = new Map<number, string[]>();
  for (const pair of unique) {
    let list = byDim.get(pair.dim);
    if (!list) {
      list = [];
      byDim.set(pair.dim, list);
    }
    list.push(pair.val);
  }

  const selectStmts: D1PreparedStatement[] = [];
  for (const [dim, vals] of byDim) {
    for (let i = 0; i < vals.length; i += 75) {
      const chunk = vals.slice(i, i + 75);
      const placeholders = chunk.map(() => "?").join(", ");
      selectStmts.push(
        db
          .prepare(
            `SELECT id, dim, val FROM analytics_dict WHERE dim = ? AND val IN (${placeholders})`,
          )
          .bind(dim, ...chunk),
      );
    }
  }
  for (let i = 0; i < selectStmts.length; i += 50) {
    const selectRes = await db.batch(selectStmts.slice(i, i + 50));
    for (const res of selectRes) {
      for (const row of (res?.results ?? []) as Array<{ id: number; dim: number; val: string }>) {
        result.set(dictLookupKey(Number(row.dim), String(row.val)), Number(row.id));
      }
    }
  }
  return result;
}

export async function hasLegacyBucketsRows(db: D1Database): Promise<boolean> {
  try {
    const row = await db.prepare("SELECT 1 AS hit FROM analytics_buckets LIMIT 1").first();
    return Boolean(row);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (msg.includes("no such table: analytics_buckets")) return false;
    throw error;
  }
}

export async function drainLegacyBucketsBatch(
  db: D1Database,
  cutoff5m: number,
  cutoff1h: number,
  cutoff1d: number,
  limit: number,
): Promise<LegacyDrainResult> {
  const deltas = new Map<string, PendingBucketDelta>();
  let rows: LegacyBucketRow[] = [];
  try {
    const res = await db
      .prepare(
        "SELECT rowid, tier, dimension, bucket_ts, metric, dim_key, count FROM analytics_buckets ORDER BY rowid ASC LIMIT ?",
      )
      .bind(limit)
      .all<LegacyBucketRow>();
    rows = res.results ?? [];
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (msg.includes("no such table: analytics_buckets")) {
      return { deltas, deleteStatements: [], migratedAll: true, drainedRows: 0, expiredRows: 0 };
    }
    throw error;
  }
  if (rows.length === 0) {
    return { deltas, deleteStatements: [], migratedAll: true, drainedRows: 0, expiredRows: 0 };
  }

  let expiredRows = 0;
  for (const row of rows) {
    const count = Number(row.count ?? 0);
    if (count <= 0) continue;
    const rawTier = Number(row.tier);
    const rawTs = Number(row.bucket_ts);
    const rawMetric = Number(row.metric);
    if (rawMetric !== METRIC.VISIT && rawMetric !== METRIC.COMMENT) continue;
    const metric = rawMetric;
    const dim = Number(row.dimension);

    let target: { tier: TierCode; bucketTs: number } | null;
    if (rawTier === TIER.DAILY_1D) {
      target =
        rawTs < cutoff1d
          ? null
          : { tier: TIER.DAILY_1D, bucketTs: floorToStep(rawTs, TIER_STEP[TIER.DAILY_1D]) };
    } else if (rawTier === TIER.HOURLY_1H) {
      if (rawTs < cutoff1d) target = null;
      else if (rawTs < cutoff1h)
        target = { tier: TIER.DAILY_1D, bucketTs: floorToStep(rawTs, TIER_STEP[TIER.DAILY_1D]) };
      else
        target = { tier: TIER.HOURLY_1H, bucketTs: floorToStep(rawTs, TIER_STEP[TIER.HOURLY_1H]) };
    } else {
      target = resolveTargetTierAndBucket(rawTs, cutoff5m, cutoff1h, cutoff1d);
    }
    if (!target) {
      expiredRows += 1;
      continue;
    }

    const delta = getOrCreateDelta(deltas, target.tier, target.bucketTs);
    if (dim === DIMENSION.TOTAL) {
      if (metric === METRIC.COMMENT) delta.comments += count;
      else delta.visits += count;
    } else if (dim === DIMENSION.PAGE || dim === DIMENSION.REGION || dim === DIMENSION.IP) {
      addStringCountToDelta(delta, dim, metric, String(row.dim_key), count);
    }
  }

  const maxRowId = Number(rows[rows.length - 1]!.rowid);
  const migratedAll = rows.length < limit;
  return {
    deltas,
    deleteStatements: [db.prepare("DELETE FROM analytics_buckets WHERE rowid <= ?").bind(maxRowId)],
    migratedAll,
    drainedRows: rows.length,
    expiredRows,
  };
}

export async function gcOrphanDictKeys(db: D1Database): Promise<number> {
  const [rollupRes, dictRes] = await db.batch([
    db.prepare("SELECT payload FROM analytics_rollups"),
    db.prepare("SELECT id FROM analytics_dict"),
  ]);

  const usedIds = new Set<number>();
  for (const row of (rollupRes?.results ?? []) as Array<{ payload: unknown }>) {
    if (!collectPayloadDictIds(row.payload, usedIds)) {
      console.warn("[analytics-insights] Aborting dict GC due to undecodable rollup payload.");
      return 0;
    }
  }

  const orphanIds: number[] = [];
  for (const row of (dictRes?.results ?? []) as Array<{ id: number }>) {
    const id = Number(row.id);
    if (!usedIds.has(id)) orphanIds.push(id);
  }
  if (orphanIds.length === 0) return 0;

  const delStmts: D1PreparedStatement[] = [];
  for (let i = 0; i < orphanIds.length; i += 80) {
    const chunk = orphanIds.slice(i, i + 80);
    const placeholders = chunk.map(() => "?").join(", ");
    delStmts.push(
      db.prepare(`DELETE FROM analytics_dict WHERE id IN (${placeholders})`).bind(...chunk),
    );
  }
  await db.batch(delStmts);
  return orphanIds.length;
}
