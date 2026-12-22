import type { AnalyticsCompactResponseDTO } from "@openrin/blog-core/contracts";
import type { RinEnv } from "@openrin/server";
import { resolveMirrorBucket, resolveTaskQueue } from "@openrin/server/bindings";
import { enqueueTask } from "@openrin/server/task-queue";
import { decodeRollupAllStrict, mergeSectionMaps, splitSectionTag } from "./codec.ts";
import {
  type DictKeyEntry,
  drainLegacyBucketsBatch,
  gcOrphanDictKeys,
  getOrCreateDelta,
  hasLegacyBucketsRows,
  internDictKeys,
  type PendingBucketDelta,
  resolveTargetTierAndBucket,
} from "./compactor-dict.ts";
import {
  acquireCompactLock,
  buildRollupUpsertStatements,
  foldRawEventsIntoDeltas,
  loadExistingRollups,
  type RawEventRow,
  type RollupRow,
  releaseCompactLock,
} from "./compactor-merge.ts";
import {
  isMissingTableError,
  parseCompactionStateJson,
  prepareWriteCompactionStateStatement,
  readBucketStorageStats,
  readCompactionState,
  writeCompactionState,
} from "./compactor-stats.ts";
import {
  type AnalyticsCompactionState,
  COMPACT_EVENTS_BATCH_LIMIT,
  COMPACT_LEGACY_BATCH_LIMIT,
  COMPACT_MIN_INTERVAL_SEC,
  computeRetentionCutoffs,
  MAX_RECENT_RAW_EVENTS,
  OPPORTUNISTIC_CHECK_INTERVAL_MS,
  RETENTION_RAW_SEC,
  TIER,
} from "./constants.ts";
import {
  decodeRecentRingJson,
  mergeRecentRingEvents,
  prepareReadRecentRingStatement,
  prepareWriteRecentRingStatement,
} from "./recent-ring.ts";
import {
  ANALYTICS_RECENT_KEY,
  drainSpooledAnalyticsEvents,
  readLegacyR2RecentRing,
} from "./spool.ts";

export { parseCompactionStateJson, readBucketStorageStats, readCompactionState };

let lastOpportunisticCheckMs = 0;

function emptyCompactResult(
  storage: AnalyticsCompactResponseDTO["storage"],
): AnalyticsCompactResponseDTO {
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

async function runCompactionInner(
  db: D1Database,
  nowSec: number,
  nowMs: number,
  env?: RinEnv,
): Promise<AnalyticsCompactResponseDTO> {
  const { cutoff5m, cutoff1h, cutoff1d } = computeRetentionCutoffs(nowSec);
  const state = await readCompactionState(db, { strict: true });
  let deltas = new Map<string, PendingBucketDelta>();
  const deleteStmts: D1PreparedStatement[] = [];
  let legacyMigrated = Boolean(state.legacyMigrated);
  let drainedLegacyRows = 0;
  let expiredLegacyRows = 0;

  // Probe analytics_buckets even if legacyMigrated was previously true so late rolling-deploy writes are drained.
  const shouldDrainLegacy = !legacyMigrated || (await hasLegacyBucketsRows(db));
  if (shouldDrainLegacy) {
    const legacy = await drainLegacyBucketsBatch(
      db,
      cutoff5m,
      cutoff1h,
      cutoff1d,
      COMPACT_LEGACY_BATCH_LIMIT,
    );
    deltas = legacy.deltas;
    deleteStmts.push(...legacy.deleteStatements);
    legacyMigrated = legacy.migratedAll;
    drainedLegacyRows = legacy.drainedRows;
    expiredLegacyRows = legacy.expiredRows;
  }

  const mirrorBucket = env ? resolveMirrorBucket(env)?.bucket : undefined;
  let spooledKeys: string[] = [];
  let spooledEvents: Awaited<ReturnType<typeof drainSpooledAnalyticsEvents>>["events"] = [];
  let recentRingMigrated = Boolean(state.recentRingMigrated);
  let legacyRingExisted = false;
  let legacyRingReadFailed = false;
  let legacyRingEvents: typeof spooledEvents = [];
  if (mirrorBucket) {
    try {
      const drained = await drainSpooledAnalyticsEvents(mirrorBucket);
      spooledKeys = drained.keys;
      spooledEvents = drained.events;
    } catch (err) {
      console.warn("[analytics-insights] Failed draining R2 analytics spool:", err);
    }
    if (!recentRingMigrated) {
      try {
        const legacyRing = await readLegacyR2RecentRing(mirrorBucket);
        legacyRingExisted = legacyRing.existed;
        legacyRingEvents = legacyRing.events;
      } catch (err) {
        legacyRingReadFailed = true;
        console.warn("[analytics-insights] Failed reading legacy R2 recent ring buffer:", err);
      }
    }
  }

  const compactedUpToId = state.compactedUpToId ?? 0;
  const eventsRes = await db
    .prepare(
      "SELECT id, ts, metric, path, region, ip, referer FROM analytics_events WHERE id > ? ORDER BY id ASC LIMIT ?",
    )
    .bind(compactedUpToId, COMPACT_EVENTS_BATCH_LIMIT)
    .all<RawEventRow>();
  const nextCompactedUpToId = Math.max(
    compactedUpToId,
    foldRawEventsIntoDeltas(
      eventsRes.results ?? [],
      deltas,
      compactedUpToId,
      cutoff5m,
      cutoff1h,
      cutoff1d,
    ),
  );
  if (spooledEvents.length > 0) {
    foldRawEventsIntoDeltas(
      spooledEvents.map((ev) => ({ id: 0, ...ev })),
      deltas,
      0,
      cutoff5m,
      cutoff1h,
      cutoff1d,
    );
  }

  const incomingRingEvents =
    legacyRingEvents.length > 0 ? [...spooledEvents, ...legacyRingEvents] : spooledEvents;
  const needRingWrite = incomingRingEvents.length > 0;

  const readBatchResults = await db.batch([
    db
      .prepare(
        "SELECT tier, bucket_ts, visits, comments, payload FROM analytics_rollups WHERE tier = ? AND bucket_ts < ?",
      )
      .bind(TIER.FINE_5M, cutoff5m),
    db
      .prepare(
        "SELECT tier, bucket_ts, visits, comments, payload FROM analytics_rollups WHERE tier = ? AND bucket_ts < ?",
      )
      .bind(TIER.HOURLY_1H, cutoff1h),
    db
      .prepare("SELECT COUNT(*) AS cnt FROM analytics_rollups WHERE tier = ? AND bucket_ts < ?")
      .bind(TIER.DAILY_1D, cutoff1d),
    ...(needRingWrite ? [prepareReadRecentRingStatement(db)] : []),
  ]);
  const [old5mRes, old1hRes, exp1dRes, ringRes] = readBatchResults;
  const existingRingEvents = needRingWrite
    ? decodeRecentRingJson(
        (ringRes?.results?.[0] as { value_json?: string } | undefined)?.value_json,
      )
    : [];
  const old5mRows = (old5mRes?.results ?? []) as RollupRow[];
  const old1hRows = (old1hRes?.results ?? []) as RollupRow[];
  const prunedExpired =
    expiredLegacyRows + Number((exp1dRes?.results?.[0] as { cnt?: number } | undefined)?.cnt ?? 0);

  for (const row of [...old5mRows, ...old1hRows]) {
    const target = resolveTargetTierAndBucket(Number(row.bucket_ts), cutoff5m, cutoff1h, cutoff1d);
    if (!target) continue;
    const decoded = decodeRollupAllStrict(row.payload);
    if (!decoded.ok) {
      throw new Error(
        `Undecodable analytics_rollups payload at tier=${row.tier} bucket_ts=${row.bucket_ts}`,
      );
    }
    const delta = getOrCreateDelta(deltas, target.tier, target.bucketTs);
    delta.visits += Number(row.visits ?? 0);
    delta.comments += Number(row.comments ?? 0);
    mergeSectionMaps(delta.sectionDeltas, decoded.sections);
  }

  const keysToIntern: DictKeyEntry[] = [];
  for (const delta of deltas.values()) {
    for (const mapKey of delta.stringCounts.keys()) {
      const sep = mapKey.indexOf("\0");
      keysToIntern.push({
        dim: splitSectionTag(Number(mapKey.slice(0, sep))).dimension,
        val: mapKey.slice(sep + 1),
      });
    }
  }
  const [dictMap, existingMap] = await Promise.all([
    internDictKeys(db, keysToIntern),
    loadExistingRollups(
      db,
      [...deltas.values()].map((d) => ({ tier: d.tier, bucketTs: d.bucketTs })),
    ),
  ]);
  const { upsertStmts, foldedTailRows } = buildRollupUpsertStatements(
    db,
    deltas,
    dictMap,
    existingMap,
  );

  const rolled5mTo1h = old5mRows.length;
  const rolled1hTo1d = old1hRows.length;
  const totalPruned = prunedExpired + foldedTailRows;
  const nowIso = new Date(nowMs).toISOString();
  const ringWriteStmt = needRingWrite
    ? prepareWriteRecentRingStatement(
        db,
        mergeRecentRingEvents(incomingRingEvents, existingRingEvents, {
          dedupe: legacyRingEvents.length > 0,
        }),
        nowIso,
      )
    : null;
  const interimState: AnalyticsCompactionState = {
    ...state,
    lastCompactedAt: nowIso,
    lastPrunedRows: totalPruned,
    compactedUpToId: nextCompactedUpToId,
    legacyMigrated,
    recentRingMigrated,
  };

  await db.batch([
    ...upsertStmts,
    db
      .prepare("DELETE FROM analytics_rollups WHERE tier = ? AND bucket_ts < ?")
      .bind(TIER.FINE_5M, cutoff5m),
    db
      .prepare("DELETE FROM analytics_rollups WHERE tier = ? AND bucket_ts < ?")
      .bind(TIER.HOURLY_1H, cutoff1h),
    db
      .prepare("DELETE FROM analytics_rollups WHERE tier = ? AND bucket_ts < ?")
      .bind(TIER.DAILY_1D, cutoff1d),
    ...deleteStmts,
    ...(ringWriteStmt ? [ringWriteStmt] : []),
    prepareWriteCompactionStateStatement(db, interimState, nowIso),
  ]);

  let prunedOverflowRows = 0;
  if (nextCompactedUpToId > 0) {
    const pruneRes = await db
      .prepare(
        "DELETE FROM analytics_events WHERE id <= ? AND (" +
          "ts < ? OR id <= COALESCE((SELECT id FROM analytics_events WHERE id <= ? ORDER BY id DESC LIMIT 1 OFFSET ?), 0))",
      )
      .bind(
        nextCompactedUpToId,
        nowSec - RETENTION_RAW_SEC,
        nextCompactedUpToId,
        MAX_RECENT_RAW_EVENTS,
      )
      .run();
    prunedOverflowRows = Number(pruneRes?.meta?.changes ?? 0);
  }
  if (rolled5mTo1h > 0 || rolled1hTo1d > 0 || prunedExpired > 0 || drainedLegacyRows > 0) {
    await gcOrphanDictKeys(db);
  }

  if (mirrorBucket && spooledKeys.length > 0) {
    await mirrorBucket.delete(spooledKeys).catch((err) => {
      console.warn("[analytics-insights] Failed deleting drained R2 spool objects:", err);
    });
  }
  if (mirrorBucket && !recentRingMigrated && !legacyRingReadFailed) {
    if (legacyRingExisted) {
      try {
        await mirrorBucket.delete(ANALYTICS_RECENT_KEY);
        recentRingMigrated = true;
      } catch (err) {
        console.warn("[analytics-insights] Failed deleting legacy R2 recent ring buffer:", err);
      }
    } else {
      recentRingMigrated = true;
    }
  }

  const storage = await readBucketStorageStats(db);
  await writeCompactionState(db, {
    lastCompactedAt: interimState.lastCompactedAt,
    lastPrunedRows: totalPruned + prunedOverflowRows,
    compactedUpToId: nextCompactedUpToId,
    legacyMigrated,
    recentRingMigrated,
    tierCounts: storage.tiers,
    storageBytes: storage.estimatedBytes,
    dictEntries: storage.dictEntries,
    rawEvents: storage.rawEvents,
    legacyRows: storage.legacyRows ?? 0,
  });

  return {
    ok: true,
    rolled5mTo1h,
    rolled1hTo1d,
    prunedExpired,
    foldedTailRows,
    prunedOverflowRows,
    storage,
  };
}

export async function compactAnalyticsBuckets(
  db: D1Database,
  options?: { nowSec?: number; env?: RinEnv },
): Promise<AnalyticsCompactResponseDTO> {
  const nowSec = options?.nowSec ?? Math.floor(Date.now() / 1000);
  const nowMs = nowSec * 1000;
  let lockToken: string | null = null;
  try {
    lockToken = await acquireCompactLock(db);
    if (!lockToken) return emptyCompactResult(await readBucketStorageStats(db));
    return await runCompactionInner(db, nowSec, nowMs, options?.env);
  } catch (error) {
    if (isMissingTableError(error)) return emptyCompactResult(await readBucketStorageStats(db));
    throw error;
  } finally {
    if (lockToken) await releaseCompactLock(db, lockToken);
  }
}

export function resetOpportunisticCompactionGate(): void {
  lastOpportunisticCheckMs = 0;
}

export function shouldCheckOpportunisticCompaction(nowMs = Date.now()): boolean {
  return nowMs - lastOpportunisticCheckMs >= OPPORTUNISTIC_CHECK_INTERVAL_MS;
}

export function enqueueOpportunisticCompaction(env: RinEnv | undefined): boolean {
  if (!env || !shouldCheckOpportunisticCompaction() || !resolveTaskQueue(env)) return false;
  lastOpportunisticCheckMs = Date.now();
  enqueueTask(env, { type: "analytics-insights:compact", data: {} }).catch((err) => {
    console.warn("[analytics-insights] Failed to enqueue opportunistic compaction:", err);
  });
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
    const state = await readCompactionState(db);
    if (state.lastCompactedAt) {
      const lastSec = Math.floor(Date.parse(state.lastCompactedAt) / 1000);
      if (Number.isFinite(lastSec) && nowSec - lastSec < COMPACT_MIN_INTERVAL_SEC) return false;
    }
    await compactAnalyticsBuckets(db, { nowSec, env: options?.env });
    return true;
  } catch (error) {
    console.warn("[analytics-insights] Opportunistic compaction failed:", error);
    return false;
  }
}
