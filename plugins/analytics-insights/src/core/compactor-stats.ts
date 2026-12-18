import type { AnalyticsStorageStatsDTO } from "@openrin/blog-core/contracts";
import { BLOG_SETTING_KEYS } from "@openrin/blog-core/contracts";
import { type AnalyticsCompactionState, ESTIMATED_BYTES_PER_ROW, TIER } from "./constants.ts";

export function isMissingTableError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes("no such table: analytics_buckets");
}

export function parseCompactionStateJson(rawJson: string | undefined): AnalyticsCompactionState {
  if (!rawJson) {
    return { lastCompactedAt: null, lastPrunedRows: 0 };
  }
  try {
    const parsed = JSON.parse(rawJson) as Partial<AnalyticsCompactionState>;
    return {
      lastCompactedAt: typeof parsed.lastCompactedAt === "string" ? parsed.lastCompactedAt : null,
      lastPrunedRows: typeof parsed.lastPrunedRows === "number" ? parsed.lastPrunedRows : 0,
    };
  } catch {
    return { lastCompactedAt: null, lastPrunedRows: 0 };
  }
}

export function buildStorageStatsFromRows(
  tierRows: ReadonlyArray<{ tier: number; cnt: number }>,
  state: AnalyticsCompactionState,
): AnalyticsStorageStatsDTO {
  let fine5m = 0;
  let hourly1h = 0;
  let daily1d = 0;
  for (const row of tierRows) {
    const count = Number(row.cnt ?? 0);
    if (row.tier === TIER.FINE_5M) fine5m = count;
    else if (row.tier === TIER.HOURLY_1H) hourly1h = count;
    else if (row.tier === TIER.DAILY_1D) daily1d = count;
  }
  const totalRows = fine5m + hourly1h + daily1d;
  return {
    totalRows,
    estimatedBytes: totalRows * ESTIMATED_BYTES_PER_ROW,
    tiers: { fine5m, hourly1h, daily1d },
    lastCompactedAt: state.lastCompactedAt,
    lastPrunedRows: state.lastPrunedRows,
  };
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
  const tierStmt = db.prepare("SELECT tier, COUNT(*) AS cnt FROM analytics_buckets GROUP BY tier");

  try {
    const [stateRes, tierRes] = await db.batch([stateStmt, tierStmt]);
    const state = parseCompactionStateJson(
      (stateRes?.results?.[0] as { value_json?: string } | undefined)?.value_json,
    );
    const tierRows = (tierRes?.results ?? []) as Array<{ tier: number; cnt: number }>;
    return buildStorageStatsFromRows(tierRows, state);
  } catch (error) {
    if (isMissingTableError(error)) {
      const state = await readCompactionState(db);
      return buildStorageStatsFromRows([], state);
    }
    throw error;
  }
}
