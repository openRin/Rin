import type { AnalyticsGranularity, AnalyticsGroupBy } from "@openrin/blog-core/contracts";

export const TIER = {
  FINE_5M: 0,
  HOURLY_1H: 1,
  DAILY_1D: 2,
} as const;
export type TierCode = (typeof TIER)[keyof typeof TIER];

export const DIMENSION = {
  TOTAL: 0,
  PAGE: 1,
  REGION: 2,
  IP: 3,
  REFERER: 4,
} as const;
export type DimensionCode = (typeof DIMENSION)[keyof typeof DIMENSION];

export const DIRECT_REFERER_KEY = "direct";
export const INTERNAL_REFERER_KEY = "internal";

export const METRIC = {
  VISIT: 0,
  COMMENT: 1,
} as const;
export type MetricCode = (typeof METRIC)[keyof typeof METRIC];

export const TIER_STEP: Record<TierCode, number> = {
  [TIER.FINE_5M]: 300,
  [TIER.HOURLY_1H]: 3600,
  [TIER.DAILY_1D]: 86400,
};

export const GRANULARITY_SECONDS: Record<Exclude<AnalyticsGranularity, "auto">, number> = {
  "5m": 300,
  "1h": 3600,
  "6h": 21600,
  "1d": 86400,
};

export const GROUP_BY_DIMENSION: Record<AnalyticsGroupBy, DimensionCode> = {
  metric: DIMENSION.TOTAL,
  page: DIMENSION.PAGE,
  referer: DIMENSION.REFERER,
  region: DIMENSION.REGION,
  ip: DIMENSION.IP,
};

export const RETENTION_5M_SEC = 48 * 3600;
export const RETENTION_1H_SEC = 30 * 86400;
export const RETENTION_1D_SEC = 365 * 86400;

export const CARDINALITY_CAP: Record<TierCode, number> = {
  [TIER.FINE_5M]: 40,
  [TIER.HOURLY_1H]: 60,
  [TIER.DAILY_1D]: 80,
};

export const OTHER_KEY = "__other__";
export const MAX_TOTAL_ROWS = 100_000;
export const TIGHT_IP_CAP = 20;
export const MAX_QUERY_BUCKETS = 366;
export const MAX_SERIES_PER_CHART = 24;
export const ESTIMATED_BYTES_PER_ROW = 48;

export const MAX_RECENT_RAW_EVENTS = 500;
export const MAX_PENDING_DELETE_SPOOL_KEYS = 1_000;
export const RETENTION_RAW_SEC = 7 * 86400;
export const COMPACT_EVENTS_BATCH_LIMIT = 5_000;
export const COMPACT_LEGACY_BATCH_LIMIT = 5_000;
export const COMPACT_LOCK_KEY = "analytics.insights.compact_lock";
export const COMPACT_LOCK_TTL_MS = 60_000;

export function computeRetentionCutoffs(nowSec: number): {
  cutoff5m: number;
  cutoff1h: number;
  cutoff1d: number;
} {
  return {
    cutoff5m: floorToStep(nowSec - RETENTION_5M_SEC, TIER_STEP[TIER.HOURLY_1H]),
    cutoff1h: floorToStep(nowSec - RETENTION_1H_SEC, TIER_STEP[TIER.DAILY_1D]),
    cutoff1d: floorToStep(nowSec - RETENTION_1D_SEC, TIER_STEP[TIER.DAILY_1D]),
  };
}

export const OPPORTUNISTIC_CHECK_INTERVAL_MS = 1_800_000;
export const COMPACT_MIN_INTERVAL_SEC = 3_600;

export interface AnalyticsCompactionTierCounts {
  fine5m: number;
  hourly1h: number;
  daily1d: number;
}

export interface AnalyticsCompactionState {
  lastCompactedAt: string | null;
  lastPrunedRows: number;
  tierCounts?: AnalyticsCompactionTierCounts;
  compactedUpToId?: number;
  legacyMigrated?: boolean;
  recentRingMigrated?: boolean;
  storageBytes?: number;
  dictEntries?: number;
  rawEvents?: number;
  legacyRows?: number;
  pendingDeleteSpoolKeys?: string[];
}

export function floorToStep(timestampSec: number, stepSeconds: number): number {
  return Math.floor(timestampSec / stepSeconds) * stepSeconds;
}
