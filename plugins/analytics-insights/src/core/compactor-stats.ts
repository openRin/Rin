import type { AnalyticsStorageStatsDTO } from "@openrin/blog-core/contracts";
import { BLOG_SETTING_KEYS } from "@openrin/blog-core/contracts";
import {
  type AnalyticsCompactionState,
  type AnalyticsCompactionTierCounts,
  TIER,
} from "./constants.ts";

export function isMissingTableError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return (
    message.includes("no such table: analytics_rollups") ||
    message.includes("no such table: analytics_events") ||
    message.includes("no such table: analytics_dict") ||
    message.includes("no such table: analytics_buckets")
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

export function parseCompactionStateJson(rawJson: string | undefined): AnalyticsCompactionState {
  if (!rawJson) {
    return { lastCompactedAt: null, lastPrunedRows: 0 };
  }
  try {
    const parsed = JSON.parse(rawJson) as Partial<AnalyticsCompactionState>;
    const tierCounts = parseTierCounts(parsed.tierCounts);
    const compactedUpToId = parseNonNegInt(parsed.compactedUpToId);
    const storageBytes = parseNonNegInt(parsed.storageBytes);
    const dictEntries = parseNonNegInt(parsed.dictEntries);
    const rawEvents = parseNonNegInt(parsed.rawEvents);
    const legacyRows = parseNonNegInt(parsed.legacyRows);
    return {
      lastCompactedAt: typeof parsed.lastCompactedAt === "string" ? parsed.lastCompactedAt : null,
      lastPrunedRows: typeof parsed.lastPrunedRows === "number" ? parsed.lastPrunedRows : 0,
      ...(tierCounts ? { tierCounts } : {}),
      ...(compactedUpToId !== undefined ? { compactedUpToId } : {}),
      ...(typeof parsed.legacyMigrated === "boolean"
        ? { legacyMigrated: parsed.legacyMigrated }
        : {}),
      ...(storageBytes !== undefined ? { storageBytes } : {}),
      ...(dictEntries !== undefined ? { dictEntries } : {}),
      ...(rawEvents !== undefined ? { rawEvents } : {}),
      ...(legacyRows !== undefined ? { legacyRows } : {}),
    };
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
  const totalRows = tiers.fine5m + tiers.hourly1h + tiers.daily1d + legacyRows;
  const estimatedBytes =
    overrides?.estimatedBytes ?? state.storageBytes ?? totalRows * 28 + legacyRows * 48;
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

export function extractTierCountsFromRows(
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

export function buildStorageStatsFromRows(
  tierRows: ReadonlyArray<{ tier: number; cnt: number }>,
  state: AnalyticsCompactionState,
): AnalyticsStorageStatsDTO {
  return buildStorageStatsFromTierCounts(extractTierCountsFromRows(tierRows), state);
}

export async function readCompactionState(db: D1Database): Promise<AnalyticsCompactionState> {
  try {
    const row = await db
      .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
      .bind(BLOG_SETTING_KEYS.ANALYTICS_INSIGHTS_STATE)
      .first<{ value_json: string }>();
    return parseCompactionStateJson(row?.value_json);
  } catch {
    return { lastCompactedAt: null, lastPrunedRows: 0 };
  }
}

export async function writeCompactionState(
  db: D1Database,
  state: AnalyticsCompactionState,
): Promise<void> {
  const nowIso = new Date().toISOString();
  await db
    .prepare(
      "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 0, ?) " +
        "ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
    )
    .bind(BLOG_SETTING_KEYS.ANALYTICS_INSIGHTS_STATE, JSON.stringify(state), nowIso)
    .run();
}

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
        "COALESCE(SUM(CASE WHEN id > COALESCE((SELECT CAST(json_extract(value_json, '$.compactedUpToId') AS INTEGER) FROM site_settings WHERE key = ? LIMIT 1), 0) THEN 1 ELSE 0 END), 0) AS pending " +
        "FROM analytics_events",
    )
    .bind(BLOG_SETTING_KEYS.ANALYTICS_INSIGHTS_STATE);

  try {
    const [stateRes, rollupRes, dictRes, eventsRes] = await db.batch([
      stateStmt,
      rollupStmt,
      dictStmt,
      eventsStmt,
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

    let legacyRows = 0;
    let legacyBytes = 0;
    if (!state.legacyMigrated) {
      try {
        const legacyRes = await db
          .prepare("SELECT COUNT(*) AS cnt FROM analytics_buckets")
          .first<{ cnt: number }>();
        legacyRows = Number(legacyRes?.cnt ?? 0);
        legacyBytes = legacyRows * 48;
      } catch (err) {
        if (!isMissingTableError(err)) throw err;
      }
    }

    return buildStorageStatsFromTierCounts(tiers, state, {
      estimatedBytes: rollupBytes + dictBytes + rawBytes + legacyBytes,
      dictEntries,
      rawEvents,
      uncompactedEvents,
      legacyRows,
    });
  } catch (error) {
    if (isMissingTableError(error)) {
      const state = await readCompactionState(db);
      return buildStorageStatsFromRows([], state);
    }
    throw error;
  }
}
