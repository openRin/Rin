import {
  decodeRollupAll,
  encodeRollupPayload,
  foldSectionCardinality,
  mergeSectionMaps,
  type RollupSectionMap,
  splitSectionTag,
} from "./codec.ts";
import {
  COMPACT_LOCK_KEY,
  COMPACT_LOCK_TTL_MS,
  CARDINALITY_CAP,
  DIMENSION,
  METRIC,
} from "./constants.ts";
import {
  addStringCountToDelta,
  bucketMapKey,
  dictLookupKey,
  getOrCreateDelta,
  type PendingBucketDelta,
  resolveTargetTierAndBucket,
} from "./compactor-dict.ts";

export interface RawEventRow {
  id: number;
  ts: number;
  metric: number;
  path: string;
  region: string;
  ip: string;
  referer: string;
}

export async function acquireCompactLock(db: D1Database, nowMs: number): Promise<boolean> {
  const staleBeforeMs = nowMs - COMPACT_LOCK_TTL_MS;
  const nowJson = JSON.stringify(nowMs);
  const nowIso = new Date(nowMs).toISOString();
  const res = await db.batch([
    db
      .prepare("DELETE FROM site_settings WHERE key = ? AND CAST(value_json AS INTEGER) < ?")
      .bind(COMPACT_LOCK_KEY, staleBeforeMs),
    db
      .prepare(
        "INSERT OR IGNORE INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 0, ?)",
      )
      .bind(COMPACT_LOCK_KEY, nowJson, nowIso),
  ]);
  return Number(res[1]?.meta?.changes ?? 0) > 0;
}

export async function releaseCompactLock(db: D1Database): Promise<void> {
  await db
    .prepare("DELETE FROM site_settings WHERE key = ?")
    .bind(COMPACT_LOCK_KEY)
    .run()
    .catch((err) => {
      console.warn("[analytics-insights] Failed to release compact lock:", err);
    });
}

export function foldRawEventsIntoDeltas(
  events: readonly RawEventRow[],
  deltas: Map<string, PendingBucketDelta>,
  initialCompactedId: number,
  nowSec: number,
  cutoff5m: number,
  cutoff1h: number,
  cutoff1d: number,
): number {
  let nextCompactedUpToId = initialCompactedId;
  for (const ev of events) {
    const id = Number(ev.id);
    if (id > nextCompactedUpToId) nextCompactedUpToId = id;
    const target = resolveTargetTierAndBucket(Number(ev.ts), nowSec, cutoff5m, cutoff1h, cutoff1d);
    if (!target) continue;
    const metric = Number(ev.metric) === METRIC.COMMENT ? METRIC.COMMENT : METRIC.VISIT;
    const delta = getOrCreateDelta(deltas, target.tier, target.bucketTs);
    if (metric === METRIC.COMMENT) delta.comments += 1;
    else delta.visits += 1;
    addStringCountToDelta(delta, DIMENSION.PAGE, metric, ev.path, 1);
    addStringCountToDelta(delta, DIMENSION.REGION, metric, ev.region || "unknown", 1);
    addStringCountToDelta(delta, DIMENSION.IP, metric, ev.ip || "unknown", 1);
  }
  return nextCompactedUpToId;
}

export interface RollupRow {
  tier: number;
  bucket_ts: number;
  visits: number;
  comments: number;
  payload: unknown;
}

export async function loadExistingRollups(
  db: D1Database,
  keys: ReadonlyArray<{ tier: number; bucketTs: number }>,
): Promise<Map<string, RollupRow>> {
  const map = new Map<string, RollupRow>();
  if (keys.length === 0) return map;
  const stmts: D1PreparedStatement[] = [];
  for (let i = 0; i < keys.length; i += 40) {
    const chunk = keys.slice(i, i + 40);
    const clauses = chunk.map(() => "(tier = ? AND bucket_ts = ?)").join(" OR ");
    const params: number[] = [];
    for (const k of chunk) {
      params.push(k.tier, k.bucketTs);
    }
    stmts.push(
      db
        .prepare(
          `SELECT tier, bucket_ts, visits, comments, payload FROM analytics_rollups WHERE ${clauses}`,
        )
        .bind(...params),
    );
  }
  const results = await db.batch(stmts);
  for (const res of results) {
    for (const row of (res?.results ?? []) as RollupRow[]) {
      map.set(bucketMapKey(Number(row.tier), Number(row.bucket_ts)), row);
    }
  }
  return map;
}

export function buildRollupUpsertStatements(
  db: D1Database,
  deltas: ReadonlyMap<string, PendingBucketDelta>,
  dictMap: ReadonlyMap<string, number>,
  existingMap: ReadonlyMap<string, RollupRow>,
): { upsertStmts: D1PreparedStatement[]; foldedTailRows: number } {
  let foldedTailRows = 0;
  const upsertStmts: D1PreparedStatement[] = [];

  for (const delta of deltas.values()) {
    const existing = existingMap.get(bucketMapKey(delta.tier, delta.bucketTs));
    const visits = Number(existing?.visits ?? 0) + delta.visits;
    const comments = Number(existing?.comments ?? 0) + delta.comments;
    const sections: RollupSectionMap = existing ? decodeRollupAll(existing.payload) : new Map();

    mergeSectionMaps(sections, delta.sectionDeltas);
    for (const [tag, count] of delta.otherCounts) {
      let dest = sections.get(tag);
      if (!dest) {
        dest = new Map();
        sections.set(tag, dest);
      }
      dest.set(0, (dest.get(0) ?? 0) + count);
    }
    for (const [mapKey, count] of delta.stringCounts) {
      const sep = mapKey.indexOf("\0");
      const tag = Number(mapKey.slice(0, sep));
      const val = mapKey.slice(sep + 1);
      const { dimension } = splitSectionTag(tag);
      const keyId = dictMap.get(dictLookupKey(dimension, val));
      if (keyId === undefined) continue;
      let dest = sections.get(tag);
      if (!dest) {
        dest = new Map();
        sections.set(tag, dest);
      }
      dest.set(keyId, (dest.get(keyId) ?? 0) + count);
    }

    const cap = CARDINALITY_CAP[delta.tier as keyof typeof CARDINALITY_CAP] ?? 60;
    for (const [tag, entryMap] of sections) {
      const { dimension } = splitSectionTag(tag);
      if (dimension === DIMENSION.PAGE || dimension === DIMENSION.IP) {
        foldedTailRows += foldSectionCardinality(entryMap, cap);
      }
    }

    const payload = encodeRollupPayload(sections);
    upsertStmts.push(
      db
        .prepare(
          "INSERT INTO analytics_rollups (tier, bucket_ts, visits, comments, payload) VALUES (?, ?, ?, ?, ?) " +
            "ON CONFLICT(tier, bucket_ts) DO UPDATE SET visits = excluded.visits, comments = excluded.comments, payload = excluded.payload",
        )
        .bind(delta.tier, delta.bucketTs, visits, comments, payload),
    );
  }

  return { upsertStmts, foldedTailRows };
}
