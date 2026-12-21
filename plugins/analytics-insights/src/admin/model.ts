import type { AnalyticsGranularity, AnalyticsGroupBy } from "@openrin/blog-core/contracts";

export type TimePresetKey = "1h" | "24h" | "7d" | "30d";

export interface TimeWindow {
  startAt: number;
  endAt: number;
}

export type DashboardTime = TimePresetKey | TimeWindow;

export const TIME_PRESETS: Record<TimePresetKey, { hours: number }> = {
  "1h": { hours: 1 },
  "24h": { hours: 24 },
  "7d": { hours: 168 },
  "30d": { hours: 720 },
};

export const TIME_PRESET_KEYS: readonly TimePresetKey[] = ["1h", "24h", "7d", "30d"];
export const GROUP_BY_KEYS: readonly AnalyticsGroupBy[] = [
  "metric",
  "page",
  "referer",
  "region",
  "ip",
];
export const GRANULARITY_KEYS: readonly AnalyticsGranularity[] = ["auto", "5m", "1h", "6h", "1d"];

const GRANULARITY_SEC_MAP: Record<Exclude<AnalyticsGranularity, "auto">, number> = {
  "5m": 300,
  "1h": 3600,
  "6h": 21600,
  "1d": 86400,
};

const MAX_SPAN_MS = 366 * 86400 * 1000;
const MAX_BUCKETS = 366;

export function isGranularityAvailable(time: DashboardTime, value: AnalyticsGranularity): boolean {
  if (value === "auto") return true;
  const step = GRANULARITY_SEC_MAP[value];
  const seconds =
    typeof time === "string" ? TIME_PRESETS[time].hours * 3600 : time.endAt - time.startAt;
  if (Math.floor(seconds / step) + 1 > MAX_BUCKETS) return false;
  if (typeof time === "string") return true;
  const first = Math.floor(time.startAt / step);
  const last = Math.floor(Math.max(time.startAt, time.endAt - 1) / step);
  return last - first + 1 <= MAX_BUCKETS;
}

export function resolveGranularity(
  time: DashboardTime,
  value: AnalyticsGranularity,
): AnalyticsGranularity {
  return isGranularityAvailable(time, value) ? value : "auto";
}

export function resolveTimeWindow(time: DashboardTime, nowMs = Date.now()): TimeWindow {
  if (typeof time !== "string") return time;
  const endAt = Math.floor(nowMs / 1000);
  return { startAt: endAt - TIME_PRESETS[time].hours * 3600, endAt };
}

export function calendarMonth(date: Date, offset = 0): Date {
  const month = new Date(date);
  month.setDate(1);
  month.setMonth(month.getMonth() + offset);
  month.setHours(0, 0, 0, 0);
  return month;
}

export function buildCalendarMonths(lastMonth: Date, today: Date) {
  return [-1, 0].map((offset) => {
    const month = calendarMonth(lastMonth, offset);
    const days = Array.from({ length: 42 }, (_, index) => {
      const date = new Date(month);
      date.setDate(1 - month.getDay() + index);
      date.setHours(0, 0, 0, 0);
      const inMonth = date.getMonth() === month.getMonth();
      return { date, inMonth, disabled: !inMonth || date > today };
    });
    return { month, days };
  });
}

export function formatLocalInput(timestampSec: number): string {
  const date = new Date(timestampSec * 1000);
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${String(date.getFullYear()).padStart(4, "0")}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function formatExactTime(timestampSec: number): string {
  return formatLocalInput(timestampSec).replace("T", " ");
}

export type TimeWindowValidationError =
  "errRequired" | "errInvalid" | "errOrder" | "errMaxSpan" | "errFuture";

export function validateTimeWindow(
  start: string,
  end: string,
  nowMs = Date.now(),
): { window: TimeWindow } | { errorKey: TimeWindowValidationError } {
  if (!start || !end) return { errorKey: "errRequired" };
  const startMs = new Date(start).getTime();
  const endMs = new Date(end).getTime();
  const withSeconds = (value: string) => (value.length === 16 ? `${value}:00` : value);
  if (
    !Number.isFinite(startMs) ||
    !Number.isFinite(endMs) ||
    formatLocalInput(startMs / 1000) !== withSeconds(start) ||
    formatLocalInput(endMs / 1000) !== withSeconds(end)
  ) {
    return { errorKey: "errInvalid" };
  }
  if (endMs <= startMs) return { errorKey: "errOrder" };
  if (endMs - startMs > MAX_SPAN_MS) return { errorKey: "errMaxSpan" };
  if (endMs > nowMs) return { errorKey: "errFuture" };
  return {
    window: {
      startAt: Math.floor(startMs / 1000),
      endAt: Math.floor(endMs / 1000),
    },
  };
}

export function formatRegionLabel(key: string, locale: string, unknownLabel: string): string {
  if (!key || key === "unknown") return unknownLabel;
  if (key === "TOR") return "Tor";
  const [country = "", region] = key.split(":");
  let countryName = country;
  try {
    const dn = new Intl.DisplayNames([locale], { type: "region" });
    countryName = dn.of(country) ?? country;
  } catch {
    countryName = country;
  }
  return region ? `${countryName} · ${region}` : countryName;
}

export function formatCompactBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export interface RefererDisplay {
  kind: "direct" | "internal" | "external";
  label: string;
  href?: string;
}

export function formatRefererDisplay(referer: string | null | undefined): RefererDisplay {
  const trimmed = (referer ?? "").trim();
  if (!trimmed) return { kind: "direct", label: "" };
  if (trimmed.startsWith("/") && !trimmed.startsWith("//") && !trimmed.startsWith("/\\")) {
    return { kind: "internal", label: trimmed };
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return { kind: "direct", label: "" };
    }
    parsed.username = "";
    parsed.password = "";
    parsed.search = "";
    parsed.hash = "";
    const host = parsed.hostname.replace(/^www\./i, "");
    const path = parsed.pathname === "/" ? "" : parsed.pathname;
    const label = `${host}${path}`.slice(0, 64);
    return { kind: "external", label: label || host, href: parsed.toString() };
  } catch {
    return { kind: "direct", label: "" };
  }
}

export interface DashboardChartSeries {
  id: string;
  name: string;
  sublabel?: string;
  values: (number | null)[];
  metric?: string;
  stack?: string;
  isOther?: boolean;
}

export interface DashboardChart {
  timestamps: number[];
  series: DashboardChartSeries[];
}

export type ChartScaleMode = "linear" | "log";

export function toggleChartSeries(hidden: ReadonlySet<string>, id: string): ReadonlySet<string> {
  const next = new Set(hidden);
  if (!next.delete(id)) next.add(id);
  return next;
}
