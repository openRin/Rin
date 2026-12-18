import type { ChartScaleMode, DashboardChart, DashboardChartSeries } from "./model.ts";

const PALETTES = {
  light: ["#2563eb", "#16a34a", "#7c3aed", "#d97706", "#db2777", "#0891b2", "#4d7c0f", "#475569"],
  dark: ["#60a5fa", "#34d399", "#a78bfa", "#fbbf24", "#f472b6", "#22d3ee", "#a3e635", "#94a3b8"],
};

export type ChartTheme = keyof typeof PALETTES;

export interface ChartBuildOptions {
  locale: string;
  scale?: ChartScaleMode;
  highlightedId?: string | null;
}

export interface ChartSize {
  width: number;
  height: number;
}

export interface ChartRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface NiceTick {
  value: number;
  rawValue: number;
}

export interface ChartYTick extends NiceTick {
  label: string;
  y: number;
}

export interface ChartXTick {
  index: number;
  timestamp: number;
  label: string;
  x: number;
}

export interface ChartBucketColumn {
  index: number;
  timestamp: number;
  x: number;
  width: number;
  centerX: number;
}

export interface ChartBarRect {
  seriesId: string;
  seriesName: string;
  color: string;
  bucketIndex: number;
  value: number;
  x: number;
  y: number;
  width: number;
  height: number;
  opacity: number;
  roundTop: boolean;
}

export interface VisibleChartSeries {
  source: DashboardChartSeries;
  color: string;
}

export interface ChartLayout {
  width: number;
  height: number;
  plot: ChartRect;
  yMax: number;
  logScale: boolean;
  yTicks: ChartYTick[];
  xTicks: ChartXTick[];
  columns: ChartBucketColumn[];
  bars: ChartBarRect[];
  visibleSeries: VisibleChartSeries[];
  highlightedId?: string;
}

export interface ChartHitResult {
  bucketIndex: number;
  seriesId: string | null;
}

export interface ChartTooltipRow {
  id: string;
  name: string;
  color: string;
  value: number;
  formattedValue: string;
  selected: boolean;
}

export interface ChartTooltipData {
  bucketIndex: number;
  timestamp: number;
  timeLabel: string;
  totalLabel?: string;
  rows: ChartTooltipRow[];
}

export function toLogValue(raw: number): number {
  return Math.log1p(Math.max(0, raw)) / Math.LN10;
}

export function chartSeriesColor(
  theme: ChartTheme,
  series: DashboardChartSeries,
  index: number,
): string {
  if (series.isOther) return theme === "dark" ? "#71717a" : "#94a3b8";
  const palette = PALETTES[theme];
  return palette[index % palette.length] ?? "#2563eb";
}

export function supportsLogScale(chart: DashboardChart, hidden: ReadonlySet<string>): boolean {
  const stacks = new Set<string>();
  let hasPositive = false;
  for (const { id, stack, values } of chart.series) {
    if (hidden.has(id)) continue;
    if (stack) {
      if (stacks.has(stack)) return false;
      stacks.add(stack);
    }
    hasPositive ||= values.some((val) => val != null && val > 0);
  }
  return hasPositive;
}

export function computeNiceTicks(
  maxRaw: number,
  options: { logScale: boolean; targetSplits?: number },
): { max: number; ticks: NiceTick[] } {
  const targetSplits = Math.max(2, options.targetSplits ?? 3);

  if (options.logScale) {
    if (!Number.isFinite(maxRaw) || maxRaw <= 0) {
      const raws = [0, 1, 3, 10];
      return {
        max: toLogValue(10),
        ticks: raws.map((rawValue) => ({ value: toLogValue(rawValue), rawValue })),
      };
    }
    let raws: number[];
    if (maxRaw <= 3) {
      const top = Math.max(1, Math.ceil(maxRaw));
      raws = Array.from({ length: top + 1 }, (_, i) => i);
    } else if (maxRaw <= 10) {
      raws = [0, 1, 3, 10];
    } else if (maxRaw <= 30) {
      raws = [0, 3, 10, 30];
    } else if (maxRaw <= 100) {
      raws = [0, 10, 30, 100];
    } else {
      const exp = Math.ceil(Math.log10(maxRaw));
      const threeBand = 3 * 10 ** (exp - 1);
      const top = maxRaw <= threeBand ? threeBand : 10 ** exp;
      raws = [0];
      for (let e = 1; e < exp; e += 1) {
        raws.push(10 ** e);
      }
      if (raws.at(-1) !== top) raws.push(top);
      if (raws.length > 5) {
        const stride = Math.ceil((raws.length - 1) / 4);
        const thinned = [0];
        for (let i = stride; i < raws.length - 1; i += stride) {
          const val = raws[i];
          if (val !== undefined) thinned.push(val);
        }
        thinned.push(top);
        raws = thinned;
      }
    }
    const ticks = raws.map((rawValue) => ({ value: toLogValue(rawValue), rawValue }));
    return { max: ticks.at(-1)?.value ?? toLogValue(10), ticks };
  }

  if (!Number.isFinite(maxRaw) || maxRaw <= 0) {
    const raws = [0, 1, 2, 3];
    return { max: 3, ticks: raws.map((rawValue) => ({ value: rawValue, rawValue })) };
  }

  const rawStep = maxRaw / targetSplits;
  const magnitude = 10 ** Math.floor(Math.log10(Math.max(rawStep, 1e-9)));
  const normalized = rawStep / magnitude;
  const multiplier = normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10;
  const step = Math.max(1, Math.round(multiplier * magnitude));
  const count = Math.max(1, Math.ceil(maxRaw / step));
  const top = count * step;
  const ticks = Array.from({ length: count + 1 }, (_, i) => {
    const v = i * step;
    return { value: v, rawValue: v };
  });
  return { max: top, ticks };
}

export function buildTooltipData(
  chart: DashboardChart,
  visibleSeries: readonly VisibleChartSeries[],
  highlightedId: string | undefined,
  hit: ChartHitResult,
  locale: string,
): ChartTooltipData | null {
  const timestamp = chart.timestamps[hit.bucketIndex];
  if (timestamp === undefined || visibleSeries.length === 0) return null;

  const exactNumber = new Intl.NumberFormat(locale);
  const dateTimeFmt = new Intl.DateTimeFormat(locale, {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });

  const focus = highlightedId ?? hit.seriesId ?? undefined;
  const ranked: Array<{ rank: number; row: ChartTooltipRow }> = [];
  let bucketTotal = 0;

  for (const { source, color } of visibleSeries) {
    const value = source.values[hit.bucketIndex] ?? 0;
    bucketTotal += value;
    if (value === 0 && visibleSeries.length > 4 && source.id !== focus) continue;
    const selected = source.id === focus;
    ranked.push({
      rank: selected ? 0 : value > 0 ? 1 : 2,
      row: {
        id: source.id,
        name: source.name,
        color,
        value,
        formattedValue: exactNumber.format(value),
        selected,
      },
    });
  }

  ranked.sort((a, b) => a.rank - b.rank || b.row.value - a.row.value);
  return {
    bucketIndex: hit.bucketIndex,
    timestamp,
    timeLabel: dateTimeFmt.format(timestamp * 1000),
    totalLabel: visibleSeries.length > 1 ? exactNumber.format(bucketTotal) : undefined,
    rows: ranked.map((entry) => entry.row),
  };
}
