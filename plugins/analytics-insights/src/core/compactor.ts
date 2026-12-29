import { type AnalyticsCompactResponseDTO, BLOG_SETTING_KEYS } from "@openrin/blog-core/contracts";
import type { RinEnv } from "@openrin/server";
import { resolveMirrorBucket, resolveTaskQueue } from "@openrin/server/bindings";
import { enqueueTask } from "@openrin/server/task-queue";
import { decodeRollupAllStrict, mergeSectionMaps, splitSectionTag } from "./codec.ts";
import * as dict from "./compactor-dict.ts";
import * as merge from "./compactor-merge.ts";
import {
  isMissingTableError,
  parseCompactionStateJson,
  parseCompactionStateJsonStrict,
  prepareWriteCompactionStateStatement,
  readBucketStorageStats,
  readCompactionState,
  SAFE_COMPACTED_ID_SQL,
  writeCompactionState,
} from "./compactor-stats.ts";
import {
  type AnalyticsCompactionState,
  COMPACT_EVENTS_BATCH_LIMIT,
  COMPACT_LEGACY_BATCH_LIMIT,
  COMPACT_MIN_INTERVAL_SEC,
  computeRetentionCutoffs,
  MAX_PENDING_DELETE_SPOOL_KEYS,
  MAX_RECENT_RAW_EVENTS,
  OPPORTUNISTIC_CHECK_INTERVAL_MS,
  RETENTION_RAW_SEC,
  TIER,
} from "./constants.ts";
import * as ring from "./recent-ring.ts";
import * as spool from "./spool.ts";

export { parseCompactionStateJson, readBucketStorageStats, readCompactionState };

const ROLLUP_RANGE = "FROM analytics_rollups WHERE tier = ? AND bucket_ts < ?";
const READ_ROLLUPS = `SELECT tier, bucket_ts, visits, comments, payload ${ROLLUP_RANGE}`;
const DELETE_ROLLUPS = `DELETE ${ROLLUP_RANGE}`;
const READ_EVENTS = `SELECT id, ts, metric, path, region, ip, referer
  FROM analytics_events WHERE id > ? ORDER BY id ASC LIMIT ?`;
const PRUNE_EVENTS = `DELETE FROM analytics_events WHERE id <= ? AND (
  ts < ? OR id <= COALESCE((
    SELECT id FROM analytics_events WHERE id <= ? ORDER BY id DESC LIMIT 1 OFFSET ?
  ), 0))`;

function warnOnFailure(message: string) {
  return (error: unknown) => console.warn(`[analytics-insights] ${message}:`, error);
}

const R2_DELETE_CHUNK_SIZE = 500;

async function drainR2(
  env: RinEnv | undefined,
  migrated: boolean,
  alreadyIngested: ReadonlySet<string>,
) {
  const spoolBucket = spool.resolveAnalyticsSpoolBucket(env);
  const mirrorBucket = env ? resolveMirrorBucket(env)?.bucket : undefined;
  const legacyBucket = mirrorBucket ?? spoolBucket;
  if (!spoolBucket && !legacyBucket) {
    const kept = [...alreadyIngested];
    return {
      events: [],
      legacyEvents: [],
      pendingDeleteKeys: kept,
      finish: async () => ({ migrated, remainingPendingDeleteKeys: kept }),
    };
  }

  const drainLimit = Math.min(
    spool.MAX_SPOOL_DRAIN_OBJECTS * spool.MAX_SPOOL_DRAIN_BATCHES,
    MAX_PENDING_DELETE_SPOOL_KEYS - alreadyIngested.size,
  );
  const drained =
    spoolBucket && drainLimit > 0
      ? await spool
          .drainSpooledAnalyticsEvents(
            spoolBucket,
            drainLimit,
            alreadyIngested,
            spool.MAX_SPOOL_DRAIN_BATCHES,
          )
          .catch(warnOnFailure("Failed draining R2 analytics spool"))
      : undefined;
  const legacy =
    migrated || !legacyBucket
      ? undefined
      : await spool
          .readLegacyR2RecentRing(legacyBucket)
          .catch(warnOnFailure("Failed reading legacy R2 recent ring buffer"));

  const remove = async (target: R2Bucket, keys: string | string[], description: string) => {
    try {
      await target.delete(keys);
      return true;
    } catch (error) {
      console.warn(`[analytics-insights] Failed deleting ${description}:`, error);
      return false;
    }
  };
  const pendingDeleteKeys = [...new Set([...alreadyIngested, ...(drained?.keys ?? [])])];

  return {
    events: drained?.events ?? [],
    legacyEvents: legacy?.events ?? [],
    pendingDeleteKeys,
    // Only acknowledge R2 objects after the D1 batch has committed.
    async finish() {
      const remainingPendingDeleteKeys: string[] = [];
      if (spoolBucket) {
        for (let i = 0; i < pendingDeleteKeys.length; i += R2_DELETE_CHUNK_SIZE) {
          const chunk = pendingDeleteKeys.slice(i, i + R2_DELETE_CHUNK_SIZE);
          if (!(await remove(spoolBucket, chunk, "drained R2 spool objects"))) {
            remainingPendingDeleteKeys.push(...chunk);
          }
        }
      } else {
        remainingPendingDeleteKeys.push(...pendingDeleteKeys);
      }
      if (!legacy || !legacyBucket) return { migrated, remainingPendingDeleteKeys };
      const nextMigrated = !legacy.existed
        ? true
        : await remove(legacyBucket, spool.ANALYTICS_RECENT_KEY, "legacy R2 recent ring buffer");
      return { migrated: nextMigrated, remainingPendingDeleteKeys };
    },
  };
}

async function prepareRollups(db: D1Database, deltas: Map<string, dict.PendingBucketDelta>) {
  const keys: dict.DictKeyEntry[] = [];
  for (const delta of deltas.values()) {
    for (const key of delta.stringCounts.keys()) {
      const sep = key.indexOf("\0");
      const { dimension } = splitSectionTag(Number(key.slice(0, sep)));
      keys.push({ dim: dimension, val: key.slice(sep + 1) });
    }
  }
  const [ids, existing] = await Promise.all([
    dict.internDictKeys(db, keys),
    merge.loadExistingRollups(db, [...deltas.values()]),
  ]);
  return merge.buildRollupUpsertStatements(db, deltas, ids, existing);
}

async function runCompactionInner(db: D1Database, nowSec: number, env?: RinEnv) {
  const nowIso = new Date(nowSec * 1000).toISOString();
  const state = await readCompactionState(db, { strict: true });
  const {
    compactedUpToId: cursor = 0,
    recentRingMigrated = false,
    pendingDeleteSpoolKeys: priorPendingDelete = [],
    ...baseState
  } = state;
  const alreadyIngested = new Set(priorPendingDelete);
  const { cutoff5m, cutoff1h, cutoff1d } = computeRetentionCutoffs(nowSec);
  const cutoffs = [cutoff5m, cutoff1h, cutoff1d] as const;

  // A rolling deploy can still write legacy rows after migration has completed.
  const legacy = await dict.drainLegacyBucketsBatch(db, ...cutoffs, COMPACT_LEGACY_BATCH_LIMIT);
  const { deltas } = legacy;
  const r2 = await drainR2(env, recentRingMigrated, alreadyIngested);
  const { results: events } = await db
    .prepare(READ_EVENTS)
    .bind(cursor, COMPACT_EVENTS_BATCH_LIMIT)
    .all<merge.RawEventRow>();
  const compactedUpToId = merge.foldRawEventsIntoDeltas(events, deltas, cursor, ...cutoffs);
  // Only D1 events advance the cursor. Legacy ring entries are for display only.
  const spooled = r2.events.map((event) => ({ id: 0, ...event }));
  merge.foldRawEventsIntoDeltas(spooled, deltas, 0, ...cutoffs);

  const incoming = [...r2.events, ...r2.legacyEvents];
  const [fine, hourly, expired, recent] = (await db.batch([
    db.prepare(READ_ROLLUPS).bind(TIER.FINE_5M, cutoff5m),
    db.prepare(READ_ROLLUPS).bind(TIER.HOURLY_1H, cutoff1h),
    db.prepare(`SELECT COUNT(*) AS cnt ${ROLLUP_RANGE}`).bind(TIER.DAILY_1D, cutoff1d),
    ...(incoming.length ? [ring.prepareReadRecentRingStatement(db)] : []),
  ])) as [
    D1Result<merge.RollupRow>,
    D1Result<merge.RollupRow>,
    D1Result<{ cnt: number }>,
    D1Result<{ value_json: string }>?,
  ];

  const oldRollups = [...fine.results, ...hourly.results];
  for (const row of oldRollups) {
    const target = dict.resolveTargetTierAndBucket(Number(row.bucket_ts), ...cutoffs);
    if (!target) continue;
    const decoded = decodeRollupAllStrict(row.payload);
    if (!decoded.ok) {
      throw new Error(
        `Undecodable analytics_rollups payload at tier=${row.tier} bucket_ts=${row.bucket_ts}`,
      );
    }
    const delta = dict.getOrCreateDelta(deltas, target.tier, target.bucketTs);
    delta.visits += Number(row.visits);
    delta.comments += Number(row.comments);
    mergeSectionMaps(delta.sectionDeltas, decoded.sections);
  }

  const { upsertStmts, foldedTailRows } = await prepareRollups(db, deltas);
  const prunedExpired = legacy.expiredRows + Number(expired.results[0]!.cnt);
  const interimBase: AnalyticsCompactionState = {
    ...baseState,
    lastCompactedAt: nowIso,
    lastPrunedRows: prunedExpired + foldedTailRows,
    compactedUpToId,
    legacyMigrated: legacy.migratedAll,
    recentRingMigrated,
  };
  const interimState: AnalyticsCompactionState = {
    ...interimBase,
    ...(r2.pendingDeleteKeys.length ? { pendingDeleteSpoolKeys: r2.pendingDeleteKeys } : {}),
  };
  const writes = [
    ...upsertStmts,
    db.prepare(DELETE_ROLLUPS).bind(TIER.FINE_5M, cutoff5m),
    db.prepare(DELETE_ROLLUPS).bind(TIER.HOURLY_1H, cutoff1h),
    db.prepare(DELETE_ROLLUPS).bind(TIER.DAILY_1D, cutoff1d),
    ...legacy.deleteStatements,
  ];
  if (incoming.length) {
    const existing = ring.decodeRecentRingJson(recent!.results[0]?.value_json);
    const merged = ring.mergeRecentRingEvents(incoming, existing, {
      dedupe: r2.legacyEvents.length > 0,
    });
    writes.push(ring.prepareWriteRecentRingStatement(db, merged, nowIso));
  }
  writes.push(prepareWriteCompactionStateStatement(db, interimState, nowIso));
  await db.batch(writes);

  let prunedOverflowRows = 0;
  if (compactedUpToId > 0) {
    const { meta } = await db
      .prepare(PRUNE_EVENTS)
      .bind(compactedUpToId, nowSec - RETENTION_RAW_SEC, compactedUpToId, MAX_RECENT_RAW_EVENTS)
      .run();
    prunedOverflowRows = Number(meta.changes);
  }
  if (oldRollups.length || prunedExpired || legacy.drainedRows) await dict.gcOrphanDictKeys(db);

  const { migrated, remainingPendingDeleteKeys } = await r2.finish();
  const lastPrunedRows = interimBase.lastPrunedRows + prunedOverflowRows;
  const storage = await readBucketStorageStats(db);
  storage.lastPrunedRows = lastPrunedRows;
  await writeCompactionState(db, {
    ...interimBase,
    lastPrunedRows,
    recentRingMigrated: migrated,
    tierCounts: storage.tiers,
    storageBytes: storage.estimatedBytes,
    dictEntries: storage.dictEntries,
    rawEvents: storage.rawEvents,
    legacyRows: storage.legacyRows ?? 0,
    ...(remainingPendingDeleteKeys.length
      ? { pendingDeleteSpoolKeys: remainingPendingDeleteKeys }
      : {}),
  });
  return {
    ok: true,
    rolled5mTo1h: fine.results.length,
    rolled1hTo1d: hourly.results.length,
    prunedExpired,
    foldedTailRows,
    prunedOverflowRows,
    storage,
  };
}

async function emptyCompactResult(db: D1Database): Promise<AnalyticsCompactResponseDTO> {
  return {
    ok: true,
    rolled5mTo1h: 0,
    rolled1hTo1d: 0,
    prunedExpired: 0,
    foldedTailRows: 0,
    prunedOverflowRows: 0,
    storage: await readBucketStorageStats(db),
  };
}

async function hasPendingCompactionWork(
  db: D1Database,
  nowSec: number,
  env?: RinEnv,
): Promise<boolean> {
  const { cutoff5m, cutoff1h, cutoff1d } = computeRetentionCutoffs(nowSec);
  const rawCutoff = nowSec - RETENTION_RAW_SEC;
  const [stateRes, eventsRes, rollupsRes, overflowRes] = (await db.batch([
    db
      .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
      .bind(BLOG_SETTING_KEYS.ANALYTICS_INSIGHTS_STATE),
    db
      .prepare(`SELECT 1 AS hit FROM analytics_events WHERE id > ${SAFE_COMPACTED_ID_SQL} LIMIT 1`)
      .bind(BLOG_SETTING_KEYS.ANALYTICS_INSIGHTS_STATE),
    db
      .prepare(
        "SELECT 1 AS hit FROM analytics_rollups WHERE (tier = ? AND bucket_ts < ?) OR (tier = ? AND bucket_ts < ?) OR (tier = ? AND bucket_ts < ?) LIMIT 1",
      )
      .bind(TIER.FINE_5M, cutoff5m, TIER.HOURLY_1H, cutoff1h, TIER.DAILY_1D, cutoff1d),
    db
      .prepare(
        `SELECT 1 AS hit FROM analytics_events WHERE id <= ${SAFE_COMPACTED_ID_SQL} AND (ts < ? OR id <= COALESCE((SELECT id FROM analytics_events WHERE id <= ${SAFE_COMPACTED_ID_SQL} ORDER BY id DESC LIMIT 1 OFFSET ?), 0)) LIMIT 1`,
      )
      .bind(
        BLOG_SETTING_KEYS.ANALYTICS_INSIGHTS_STATE,
        rawCutoff,
        BLOG_SETTING_KEYS.ANALYTICS_INSIGHTS_STATE,
        MAX_RECENT_RAW_EVENTS,
      ),
  ])) as [
    D1Result<{ value_json?: string }>,
    D1Result<{ hit?: number }>,
    D1Result<{ hit?: number }>,
    D1Result<{ hit?: number }>,
  ];

  const state = parseCompactionStateJsonStrict(stateRes?.results?.[0]?.value_json);
  if ((state.pendingDeleteSpoolKeys?.length ?? 0) > 0) return true;
  if (eventsRes?.results?.length) return true;
  if (rollupsRes?.results?.length) return true;
  if (overflowRes?.results?.length) return true;

  try {
    const legacy = await db.prepare("SELECT 1 AS hit FROM analytics_buckets LIMIT 1").first();
    if (legacy) return true;
  } catch (error) {
    if (!isMissingTableError(error)) throw error;
  }

  const spoolBucket = spool.resolveAnalyticsSpoolBucket(env);
  const mirrorBucket = env ? resolveMirrorBucket(env)?.bucket : undefined;
  const legacyBucket = mirrorBucket ?? spoolBucket;
  if (legacyBucket && !state.recentRingMigrated) return true;
  if (spoolBucket) {
    try {
      const listed = await spoolBucket.list({ prefix: spool.ANALYTICS_SPOOL_PREFIX, limit: 1 });
      if ((listed.objects?.length ?? 0) > 0) return true;
    } catch (error) {
      warnOnFailure("Failed checking R2 analytics spool")(error);
      return true;
    }
  }
  return false;
}

export async function compactAnalyticsBuckets(
  db: D1Database,
  options?: { nowSec?: number; env?: RinEnv },
): Promise<AnalyticsCompactResponseDTO> {
  const nowSec = options?.nowSec ?? Math.floor(Date.now() / 1000);
  let lockToken: string | null = null;
  try {
    const hasWork = await hasPendingCompactionWork(db, nowSec, options?.env);
    if (!hasWork) return await emptyCompactResult(db);
    lockToken = await merge.acquireCompactLock(db);
    if (!lockToken) return await emptyCompactResult(db);
    return await runCompactionInner(db, nowSec, options?.env);
  } catch (error) {
    if (isMissingTableError(error)) return await emptyCompactResult(db);
    throw error;
  } finally {
    if (lockToken) await merge.releaseCompactLock(db, lockToken);
  }
}

let lastOpportunisticCheckMs = 0;

export function resetOpportunisticCompactionGate(): void {
  lastOpportunisticCheckMs = 0;
}

export function shouldCheckOpportunisticCompaction(nowMs = Date.now()): boolean {
  return nowMs - lastOpportunisticCheckMs >= OPPORTUNISTIC_CHECK_INTERVAL_MS;
}

export function enqueueOpportunisticCompaction(env: RinEnv | undefined): boolean {
  if (!env || !shouldCheckOpportunisticCompaction() || !resolveTaskQueue(env)) return false;
  lastOpportunisticCheckMs = Date.now();
  enqueueTask(env, {
    type: "analytics-insights:compact",
    data: {},
    _job: { id: "", silent: true },
  }).catch(warnOnFailure("Failed to enqueue opportunistic compaction"));
  return true;
}

export async function maybeRunOpportunisticCompaction(
  db: D1Database,
  nowSec = Math.floor(Date.now() / 1000),
  options?: { bypassIsolateGate?: boolean; env?: RinEnv },
): Promise<boolean> {
  const nowMs = nowSec * 1000;
  if (!options?.bypassIsolateGate && !shouldCheckOpportunisticCompaction(nowMs)) return false;
  lastOpportunisticCheckMs = nowMs;
  try {
    const { lastCompactedAt } = await readCompactionState(db);
    if (lastCompactedAt) {
      const lastSec = Math.floor(Date.parse(lastCompactedAt) / 1000);
      if (Number.isFinite(lastSec) && nowSec - lastSec < COMPACT_MIN_INTERVAL_SEC) return false;
    }
    await compactAnalyticsBuckets(db, { nowSec, env: options?.env });
    return true;
  } catch (error) {
    if (isMissingTableError(error)) {
      console.warn("[analytics-insights] Opportunistic compaction failed (missing table):", error);
      return false;
    }
    console.warn("[analytics-insights] Opportunistic compaction failed:", error);
    throw error;
  }
}
