import type { AnalyticsStorageStatsDTO } from "@openrin/blog-core/contracts";
import { BLOG_SETTING_KEYS } from "@openrin/blog-core/contracts";
import {
  type AnalyticsCompactionState,
  type AnalyticsCompactionTierCounts,
  ESTIMATED_BYTES_PER_ROW,
  MAX_PENDING_DELETE_SPOOL_KEYS,
  TIER,
} from "./constants.ts";
import { prepareReadRecentRingSizeStatement } from "./recent-ring.ts";

export function isMissingTableError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return (
    message.includes("no such table: analytics_rollups") ||
    message.includes("no such table: analytics_events") ||
    message.includes("no such table: analytics_dict") ||
    message.includes("no such table: analytics_buckets") ||
    message.includes("no such table: site_settings")
  );
}

function parseNonNegInt(raw: unknown): number | undefined {
  const num = Number(raw);
  return Number.isFinite(num) && num >= 0 ? Math.floor(num) : undefined;
}

function parseTierCounts(raw: unknown): AnalyticsCompactionTierCounts | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  const fine5m = parseNonNegInt(r.fine5m);
  const hourly1h = parseNonNegInt(r.hourly1h);
  const daily1d = parseNonNegInt(r.daily1d);
  if (fine5m === undefined || hourly1h === undefined || daily1d === undefined) {
    return undefined;
  }
  return { fine5m, hourly1h, daily1d };
}

export function parseCompactionStateJsonStrict(
  rawJson: string | undefined,
): AnalyticsCompactionState {
  if (!rawJson) {
    return { lastCompactedAt: null, lastPrunedRows: 0 };
  }
  const parsed = JSON.parse(rawJson) as Partial<AnalyticsCompactionState>;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Invalid analytics compaction state JSON object");
  }
  const tierCounts = parseTierCounts(parsed.tierCounts);
  const compactedUpToId = parseNonNegInt(parsed.compactedUpToId);
  const storageBytes = parseNonNegInt(parsed.storageBytes);
  const dictEntries = parseNonNegInt(parsed.dictEntries);
  const rawEvents = parseNonNegInt(parsed.rawEvents);
  const legacyRows = parseNonNegInt(parsed.legacyRows);
  const pendingDeleteSpoolKeys: string[] = [];
  if (Array.isArray(parsed.pendingDeleteSpoolKeys)) {
    const seen = new Set<string>();
    for (const item of parsed.pendingDeleteSpoolKeys) {
      if (typeof item === "string" && item.length > 0 && !seen.has(item)) {
        seen.add(item);
        pendingDeleteSpoolKeys.push(item);
        if (pendingDeleteSpoolKeys.length >= MAX_PENDING_DELETE_SPOOL_KEYS) break;
      }
    }
  }
  return {
    lastCompactedAt: typeof parsed.lastCompactedAt === "string" ? parsed.lastCompactedAt : null,
    lastPrunedRows: typeof parsed.lastPrunedRows === "number" ? parsed.lastPrunedRows : 0,
    ...(tierCounts ? { tierCounts } : {}),
    ...(compactedUpToId !== undefined ? { compactedUpToId } : {}),
    ...(typeof parsed.legacyMigrated === "boolean"
      ? { legacyMigrated: parsed.legacyMigrated }
      : {}),
    ...(typeof parsed.recentRingMigrated === "boolean"
      ? { recentRingMigrated: parsed.recentRingMigrated }
      : {}),
    ...(storageBytes !== undefined ? { storageBytes } : {}),
    ...(dictEntries !== undefined ? { dictEntries } : {}),
    ...(rawEvents !== undefined ? { rawEvents } : {}),
    ...(legacyRows !== undefined ? { legacyRows } : {}),
    ...(pendingDeleteSpoolKeys.length ? { pendingDeleteSpoolKeys } : {}),
  };
}

export function parseCompactionStateJson(rawJson: string | undefined): AnalyticsCompactionState {
  try {
    return parseCompactionStateJsonStrict(rawJson);
  } catch {
    return { lastCompactedAt: null, lastPrunedRows: 0 };
  }
}

export function buildStorageStatsFromTierCounts(
  tiers: AnalyticsCompactionTierCounts,
  state: AnalyticsCompactionState,
  overrides?: {
    estimatedBytes?: number;
    dictEntries?: number;
    rawEvents?: number;
    uncompactedEvents?: number;
    legacyRows?: number;
  },
): AnalyticsStorageStatsDTO {
  const legacyRows = overrides?.legacyRows ?? state.legacyRows ?? 0;
  const rollupRows = tiers.fine5m + tiers.hourly1h + tiers.daily1d;
  const totalRows = rollupRows + legacyRows;
  const estimatedBytes =
    overrides?.estimatedBytes ??
    state.storageBytes ??
    rollupRows * 28 + legacyRows * ESTIMATED_BYTES_PER_ROW;
  return {
    totalRows,
    estimatedBytes,
    tiers,
    ...(overrides?.dictEntries !== undefined || state.dictEntries !== undefined
      ? { dictEntries: overrides?.dictEntries ?? state.dictEntries }
      : {}),
    ...(overrides?.rawEvents !== undefined || state.rawEvents !== undefined
      ? { rawEvents: overrides?.rawEvents ?? state.rawEvents }
      : {}),
    ...(overrides?.uncompactedEvents !== undefined
      ? { uncompactedEvents: overrides.uncompactedEvents }
      : {}),
    ...(legacyRows > 0 ? { legacyRows } : {}),
    lastCompactedAt: state.lastCompactedAt,
    lastPrunedRows: state.lastPrunedRows,
  };
}

function extractTierCountsFromRows(
  tierRows: ReadonlyArray<{ tier: number; cnt: number }>,
): AnalyticsCompactionTierCounts {
  let fine5m = 0;
  let hourly1h = 0;
  let daily1d = 0;
  for (const row of tierRows) {
    const count = Number(row.cnt ?? 0);
    if (row.tier === TIER.FINE_5M) fine5m = count;
    else if (row.tier === TIER.HOURLY_1H) hourly1h = count;
    else if (row.tier === TIER.DAILY_1D) daily1d = count;
  }
  return { fine5m, hourly1h, daily1d };
}

export async function readCompactionState(
  db: D1Database,
  options?: { strict?: boolean },
): Promise<AnalyticsCompactionState> {
  const row = await db
    .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
    .bind(BLOG_SETTING_KEYS.ANALYTICS_INSIGHTS_STATE)
    .first<{ value_json: string }>();
  if (options?.strict) {
    return parseCompactionStateJsonStrict(row?.value_json);
  }
  return parseCompactionStateJson(row?.value_json);
}

export function prepareWriteCompactionStateStatement(
  db: D1Database,
  state: AnalyticsCompactionState,
  nowIso = new Date().toISOString(),
): D1PreparedStatement {
  return db
    .prepare(
      "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 0, ?) " +
        "ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
    )
    .bind(BLOG_SETTING_KEYS.ANALYTICS_INSIGHTS_STATE, JSON.stringify(state), nowIso);
}

export async function writeCompactionState(
  db: D1Database,
  state: AnalyticsCompactionState,
): Promise<void> {
  await prepareWriteCompactionStateStatement(db, state).run();
}

async function countLegacyRowsSafe(db: D1Database): Promise<number> {
  try {
    const legacyRes = await db
      .prepare("SELECT COUNT(*) AS cnt FROM analytics_buckets")
      .first<{ cnt: number }>();
    return Number(legacyRes?.cnt ?? 0);
  } catch (err) {
    if (isMissingTableError(err)) return 0;
    throw err;
  }
}

export const SAFE_COMPACTED_ID_SQL =
  "COALESCE((SELECT CASE WHEN json_valid(value_json) THEN CAST(json_extract(value_json, '$.compactedUpToId') AS INTEGER) ELSE 0 END FROM site_settings WHERE key = ? LIMIT 1), 0)";

export async function readBucketStorageStats(db: D1Database): Promise<AnalyticsStorageStatsDTO> {
  const stateStmt = db
    .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
    .bind(BLOG_SETTING_KEYS.ANALYTICS_INSIGHTS_STATE);
  const rollupStmt = db.prepare(
    "SELECT tier, COUNT(*) AS cnt, COALESCE(SUM(LENGTH(payload) + 20), 0) AS bytes FROM analytics_rollups GROUP BY tier",
  );
  const dictStmt = db.prepare(
    "SELECT COUNT(*) AS cnt, COALESCE(SUM(LENGTH(val) + 16), 0) AS bytes FROM analytics_dict",
  );
  const eventsStmt = db
    .prepare(
      "SELECT COUNT(*) AS cnt, COALESCE(SUM(LENGTH(path) + LENGTH(region) + LENGTH(ip) + LENGTH(referer) + 24), 0) AS bytes, " +
        `COALESCE(SUM(CASE WHEN id > ${SAFE_COMPACTED_ID_SQL} THEN 1 ELSE 0 END), 0) AS pending ` +
        "FROM analytics_events",
    )
    .bind(BLOG_SETTING_KEYS.ANALYTICS_INSIGHTS_STATE);
  const ringSizeStmt = prepareReadRecentRingSizeStatement(db);

  try {
    const [stateRes, rollupRes, dictRes, eventsRes, ringSizeRes] = await db.batch([
      stateStmt,
      rollupStmt,
      dictStmt,
      eventsStmt,
      ringSizeStmt,
    ]);
    const state = parseCompactionStateJson(
      (stateRes?.results?.[0] as { value_json?: string } | undefined)?.value_json,
    );
    const tierRows = (rollupRes?.results ?? []) as Array<{
      tier: number;
      cnt: number;
      bytes?: number;
    }>;
    const tiers = extractTierCountsFromRows(tierRows);
    const rollupBytes = tierRows.reduce((sum, r) => sum + Number(r.bytes ?? 0), 0);

    const dictRow = dictRes?.results?.[0] as { cnt?: number; bytes?: number } | undefined;
    const dictEntries = Number(dictRow?.cnt ?? 0);
    const dictBytes = Number(dictRow?.bytes ?? 0);

    const eventsRow = eventsRes?.results?.[0] as
      | { cnt?: number; bytes?: number; pending?: number }
      | undefined;
    const rawEvents = Number(eventsRow?.cnt ?? 0);
    const rawBytes = Number(eventsRow?.bytes ?? 0);
    const uncompactedEvents = Number(eventsRow?.pending ?? 0);
    const ringBytes = Number(
      (ringSizeRes?.results?.[0] as { bytes?: number } | undefined)?.bytes ?? 0,
    );
    const legacyRows = state.legacyMigrated ? 0 : await countLegacyRowsSafe(db);

    return buildStorageStatsFromTierCounts(tiers, state, {
      estimatedBytes:
        rollupBytes + dictBytes + rawBytes + ringBytes + legacyRows * ESTIMATED_BYTES_PER_ROW,
      dictEntries,
      rawEvents,
      uncompactedEvents,
      legacyRows,
    });
  } catch (error) {
    if (isMissingTableError(error)) {
      const state = await readCompactionState(db);
      const legacyRows = await countLegacyRowsSafe(db);
      return buildStorageStatsFromTierCounts({ fine5m: 0, hourly1h: 0, daily1d: 0 }, state, {
        legacyRows,
        estimatedBytes: legacyRows * ESTIMATED_BYTES_PER_ROW,
      });
    }
    throw error;
  }
}
