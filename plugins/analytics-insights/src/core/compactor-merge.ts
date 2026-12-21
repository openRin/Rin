import {
  decodeRollupAllStrict,
  encodeRollupPayload,
  foldSectionCardinality,
  mergeSectionMaps,
  type RollupSectionMap,
  splitSectionTag,
} from "./codec.ts";
import {
  addStringCountToDelta,
  bucketMapKey,
  dictLookupKey,
  getOrCreateDelta,
  type PendingBucketDelta,
  resolveTargetTierAndBucket,
} from "./compactor-dict.ts";
import {
  CARDINALITY_CAP,
  COMPACT_LOCK_KEY,
  COMPACT_LOCK_TTL_MS,
  DIMENSION,
  METRIC,
} from "./constants.ts";
import { normalizeRefererKey } from "./referer.ts";

export interface RollupRow {
  tier: number;
  bucket_ts: number;
  visits: number;
  comments: number;
  payload: unknown;
}

export interface RawEventRow {
  id: number;
  ts: number;
  metric: number;
  path: string;
  region: string;
  ip: string;
  referer: string;
}

function getOrCreateSection(sections: RollupSectionMap, tag: number): Map<number, number> {
  let dest = sections.get(tag);
  if (!dest) {
    dest = new Map();
    sections.set(tag, dest);
  }
  return dest;
}

export async function acquireCompactLock(db: D1Database): Promise<string | null> {
  const wallNowMs = Date.now();
  const token = JSON.stringify({
    token: crypto.randomUUID(),
    expiresAt: wallNowMs + COMPACT_LOCK_TTL_MS,
  });
  const nowIso = new Date(wallNowMs).toISOString();
  const res = await db.batch([
    db
      .prepare(
        "DELETE FROM site_settings WHERE key = ? AND (" +
          "CASE WHEN json_valid(value_json) THEN COALESCE(CAST(json_extract(value_json, '$.expiresAt') AS INTEGER), 0) ELSE 0 END" +
          ") < ?",
      )
      .bind(COMPACT_LOCK_KEY, wallNowMs),
    db
      .prepare(
        "INSERT OR IGNORE INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 0, ?)",
      )
      .bind(COMPACT_LOCK_KEY, token, nowIso),
  ]);
  return Number(res[1]?.meta?.changes ?? 0) > 0 ? token : null;
}

export async function releaseCompactLock(db: D1Database, lockToken: string): Promise<void> {
  await db
    .prepare("DELETE FROM site_settings WHERE key = ? AND value_json = ?")
    .bind(COMPACT_LOCK_KEY, lockToken)
    .run()
    .catch((err) => {
      console.warn("[analytics-insights] Failed to release compact lock:", err);
    });
}

export function foldRawEventsIntoDeltas(
  events: readonly RawEventRow[],
  deltas: Map<string, PendingBucketDelta>,
  initialCompactedId: number,
  cutoff5m: number,
  cutoff1h: number,
  cutoff1d: number,
): number {
  let nextCompactedUpToId = initialCompactedId;
  for (const ev of events) {
    const id = Number(ev.id);
    if (id > nextCompactedUpToId) nextCompactedUpToId = id;
    const target = resolveTargetTierAndBucket(Number(ev.ts), cutoff5m, cutoff1h, cutoff1d);
    if (!target) continue;
    const rawMetric = Number(ev.metric);
    if (rawMetric !== METRIC.VISIT && rawMetric !== METRIC.COMMENT) continue;
    const delta = getOrCreateDelta(deltas, target.tier, target.bucketTs);
    if (rawMetric === METRIC.COMMENT) delta.comments += 1;
    else delta.visits += 1;
    addStringCountToDelta(delta, DIMENSION.PAGE, rawMetric, ev.path, 1);
    addStringCountToDelta(delta, DIMENSION.REGION, rawMetric, ev.region || "unknown", 1);
    addStringCountToDelta(delta, DIMENSION.IP, rawMetric, ev.ip || "unknown", 1);
    addStringCountToDelta(delta, DIMENSION.REFERER, rawMetric, normalizeRefererKey(ev.referer), 1);
  }
  return nextCompactedUpToId;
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
    for (const k of chunk) params.push(k.tier, k.bucketTs);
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
    let sections: RollupSectionMap;
    if (existing) {
      const decoded = decodeRollupAllStrict(existing.payload);
      if (!decoded.ok) {
        throw new Error(
          `Undecodable analytics_rollups payload at tier=${delta.tier} bucket_ts=${delta.bucketTs}`,
        );
      }
      sections = decoded.sections;
    } else {
      sections = new Map();
    }

    mergeSectionMaps(sections, delta.sectionDeltas);
    for (const [tag, count] of delta.otherCounts) {
      const dest = getOrCreateSection(sections, tag);
      dest.set(0, (dest.get(0) ?? 0) + count);
    }
    for (const [mapKey, count] of delta.stringCounts) {
      const sep = mapKey.indexOf("\0");
      const tag = Number(mapKey.slice(0, sep));
      const { dimension } = splitSectionTag(tag);
      const keyId = dictMap.get(dictLookupKey(dimension, mapKey.slice(sep + 1)));
      if (keyId === undefined) continue;
      const dest = getOrCreateSection(sections, tag);
      dest.set(keyId, (dest.get(keyId) ?? 0) + count);
    }

    const cap = CARDINALITY_CAP[delta.tier];
    for (const [tag, entryMap] of sections) {
      const { dimension } = splitSectionTag(tag);
      if (
        dimension === DIMENSION.PAGE ||
        dimension === DIMENSION.IP ||
        dimension === DIMENSION.REFERER
      ) {
        foldedTailRows += foldSectionCardinality(entryMap, cap);
      }
    }

    upsertStmts.push(
      db
        .prepare(
          "INSERT INTO analytics_rollups (tier, bucket_ts, visits, comments, payload) VALUES (?, ?, ?, ?, ?) " +
            "ON CONFLICT(tier, bucket_ts) DO UPDATE SET visits = excluded.visits, comments = excluded.comments, payload = excluded.payload",
        )
        .bind(delta.tier, delta.bucketTs, visits, comments, encodeRollupPayload(sections)),
    );
  }

  return { upsertStmts, foldedTailRows };
}
