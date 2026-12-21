import type { AnalyticsCompactResponseDTO } from "@openrin/blog-core/contracts";
import { BLOG_SETTING_KEYS } from "@openrin/blog-core/contracts";
import { decodeRollupAll, mergeSectionMaps, splitSectionTag } from "./codec.ts";
import {
  type DictKeyEntry,
  drainLegacyBucketsBatch,
  gcOrphanDictKeys,
  getOrCreateDelta,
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
  releaseCompactLock,
  type RollupRow,
} from "./compactor-merge.ts";
import {
  buildStorageStatsFromRows,
  isMissingTableError,
  parseCompactionStateJson,
  readBucketStorageStats,
  readCompactionState,
  writeCompactionState,
} from "./compactor-stats.ts";
import {
  type AnalyticsCompactionState,
  COMPACT_EVENTS_BATCH_LIMIT,
  COMPACT_LEGACY_BATCH_LIMIT,
  COMPACT_MIN_INTERVAL_SEC,
  floorToStep,
  MAX_RECENT_RAW_EVENTS,
  OPPORTUNISTIC_CHECK_INTERVAL_MS,
  RETENTION_1D_SEC,
  RETENTION_1H_SEC,
  RETENTION_5M_SEC,
  RETENTION_RAW_SEC,
  TIER,
} from "./constants.ts";

export {
  buildStorageStatsFromRows,
  parseCompactionStateJson,
  readBucketStorageStats,
  readCompactionState,
};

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
  cutoff5m: number,
  cutoff1h: number,
  cutoff1d: number,
): Promise<AnalyticsCompactResponseDTO> {
  const state = await readCompactionState(db);
  let deltas = new Map<string, PendingBucketDelta>();
  const deleteStmts: D1PreparedStatement[] = [];
  let legacyMigrated = Boolean(state.legacyMigrated);
  let drainedLegacyRows = 0;
  let expiredLegacyRows = 0;
  if (!legacyMigrated) {
    const legacy = await drainLegacyBucketsBatch(
      db,
      nowSec,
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

  const compactedUpToId = state.compactedUpToId ?? 0;
  const eventsRes = await db
    .prepare(
      "SELECT id, ts, metric, path, region, ip, referer FROM analytics_events WHERE id > ? ORDER BY id ASC LIMIT ?",
    )
    .bind(compactedUpToId, COMPACT_EVENTS_BATCH_LIMIT)
    .all<RawEventRow>();
  const nextCompactedUpToId = foldRawEventsIntoDeltas(
    eventsRes.results ?? [],
    deltas,
    compactedUpToId,
    nowSec,
    cutoff5m,
    cutoff1h,
    cutoff1d,
  );

  const [old5mRes, old1hRes, exp1dRes] = await db.batch([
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
  ]);
  const old5mRows = (old5mRes?.results ?? []) as RollupRow[];
  const old1hRows = (old1hRes?.results ?? []) as RollupRow[];
  const prunedExpired =
    expiredLegacyRows +
    Number((exp1dRes?.results?.[0] as { cnt?: number } | undefined)?.cnt ?? 0);

  for (const row of [...old5mRows, ...old1hRows]) {
    const target = resolveTargetTierAndBucket(
      Number(row.bucket_ts),
      nowSec,
      cutoff5m,
      cutoff1h,
      cutoff1d,
    );
    if (!target) continue;
    const delta = getOrCreateDelta(deltas, target.tier, target.bucketTs);
    delta.visits += Number(row.visits ?? 0);
    delta.comments += Number(row.comments ?? 0);
    mergeSectionMaps(delta.sectionDeltas, decodeRollupAll(row.payload));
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
  const interimState: AnalyticsCompactionState = {
    ...state,
    lastCompactedAt: new Date(nowMs).toISOString(),
    lastPrunedRows: totalPruned,
    compactedUpToId: nextCompactedUpToId,
    legacyMigrated,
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
    db
      .prepare(
        "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 0, ?) " +
          "ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
      )
      .bind(
        BLOG_SETTING_KEYS.ANALYTICS_INSIGHTS_STATE,
        JSON.stringify(interimState),
        new Date(nowMs).toISOString(),
      ),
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

  const storage = await readBucketStorageStats(db);
  await writeCompactionState(db, {
    lastCompactedAt: interimState.lastCompactedAt,
    lastPrunedRows: totalPruned + prunedOverflowRows,
    compactedUpToId: nextCompactedUpToId,
    legacyMigrated,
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
  options?: { nowSec?: number },
): Promise<AnalyticsCompactResponseDTO> {
  const nowSec = options?.nowSec ?? Math.floor(Date.now() / 1000);
  const nowMs = nowSec * 1000;
  const cutoff5m = floorToStep(nowSec - RETENTION_5M_SEC, 3600);
  const cutoff1h = floorToStep(nowSec - RETENTION_1H_SEC, 86400);
  const cutoff1d = floorToStep(nowSec - RETENTION_1D_SEC, 86400);

  let lockAcquired = false;
  try {
    lockAcquired = await acquireCompactLock(db, nowMs);
    if (!lockAcquired) return emptyCompactResult(await readBucketStorageStats(db));
    return await runCompactionInner(db, nowSec, nowMs, cutoff5m, cutoff1h, cutoff1d);
  } catch (error) {
    if (isMissingTableError(error)) return emptyCompactResult(await readBucketStorageStats(db));
    throw error;
  } finally {
    if (lockAcquired) await releaseCompactLock(db);
  }
}

export async function maybeRunOpportunisticCompaction(
  db: D1Database,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<void> {
  const nowMs = nowSec * 1000;
  if (nowMs - lastOpportunisticCheckMs < OPPORTUNISTIC_CHECK_INTERVAL_MS) return;
  lastOpportunisticCheckMs = nowMs;
  try {
    const state = await readCompactionState(db);
    if (state.lastCompactedAt) {
      const lastSec = Math.floor(Date.parse(state.lastCompactedAt) / 1000);
      if (Number.isFinite(lastSec) && nowSec - lastSec < COMPACT_MIN_INTERVAL_SEC) return;
    }
    await compactAnalyticsBuckets(db, { nowSec });
  } catch {
    // Never fail foreground or background requests on opportunistic compaction.
  }
}
