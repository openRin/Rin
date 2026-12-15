import type { BarSeriesOption } from "echarts/charts";
import type { GridComponentOption, TooltipComponentOption } from "echarts/components";
import type { ComposeOption } from "echarts/core";
import type { ChartScaleMode, DashboardChart, DashboardChartSeries } from "./model.ts";

const PALETTES = {
  light: ["#2563eb", "#16a34a", "#7c3aed", "#d97706", "#db2777", "#0891b2", "#4d7c0f", "#475569"],
  dark: ["#60a5fa", "#34d399", "#a78bfa", "#fbbf24", "#f472b6", "#22d3ee", "#a3e635", "#94a3b8"],
};

export type ChartTheme = keyof typeof PALETTES;
export type DashboardChartOption = ComposeOption<
  BarSeriesOption | GridComponentOption | TooltipComponentOption
>;

const HTML_ENTITIES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

function encodeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => HTML_ENTITIES[ch] ?? ch);
}

function tooltipMarker(color: string): string {
  return `<span style="display:inline-block;margin-right:6px;border-radius:999px;width:8px;height:8px;background-color:${encodeHtml(color)};flex-shrink:0;"></span>`;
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

export interface ChartBuildOptions {
  locale: string;
  scale?: ChartScaleMode;
  highlightedId?: string | null;
}

export function buildChartOption(
  chart: DashboardChart,
  hidden: ReadonlySet<string>,
  theme: ChartTheme,
  options: ChartBuildOptions,
): DashboardChartOption {
  const dark = theme === "dark";
  const logScale = options.scale === "log" && supportsLogScale(chart, hidden);
  const subdued = dark ? "#a1a1aa" : "#71717a";
  const divider = dark ? "rgba(255, 255, 255, 0.08)" : "rgba(24, 24, 27, 0.08)";

  const shortTime = new Intl.DateTimeFormat(options.locale, {
    hour: "2-digit",
    minute: "2-digit",
  });
  const shortDateTime = new Intl.DateTimeFormat(options.locale, {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
  const exactNumber = new Intl.NumberFormat(options.locale);
  const axisNumber = new Intl.NumberFormat(options.locale, {
    notation: "compact",
    maximumFractionDigits: 1,
  });

  const timestamps = chart.timestamps.map(String);
  const first = chart.timestamps[0] ?? 0;
  const last = chart.timestamps.at(-1) ?? first;
  const sameDay = new Date(first * 1000).toDateString() === new Date(last * 1000).toDateString();
  const axisTime = sameDay ? shortTime : shortDateTime;
  const formatAxisTime = (value: string | number | Date) => axisTime.format(Number(value) * 1000);

  const visible = chart.series.flatMap((source, index) =>
    hidden.has(source.id) ? [] : [{ source, color: chartSeriesColor(theme, source, index) }],
  );
  const highlightedId = visible.find(({ source }) => source.id === options.highlightedId)?.source
    .id;

  const series = visible.map<BarSeriesOption>(({ source, color }) => {
    const opacity = highlightedId !== undefined && source.id !== highlightedId ? 0.22 : 1;
    const data = logScale
      ? source.values.map((val) => (val == null ? null : Math.log1p(Math.max(0, val)) / Math.LN10))
      : source.values;
    return {
      type: "bar",
      id: source.id,
      name: source.name,
      stack: source.stack,
      data,
      barMaxWidth: source.stack ? 28 : 24,
      barGap: "20%",
      barCategoryGap: "32%",
      itemStyle: { color, opacity, borderRadius: source.stack ? 0 : [3, 3, 0, 0] },
      emphasis: { disabled: true },
    };
  });

  return {
    animation: false,
    grid: { top: 10, right: 12, bottom: 4, left: 4, containLabel: true },
    tooltip: {
      trigger: "axis",
      axisPointer: { type: "shadow" },
      renderMode: "html",
      appendToBody: true,
      confine: true,
      transitionDuration: 0,
      backgroundColor: "var(--rin-surface)",
      borderColor: "var(--rin-border)",
      borderWidth: 1,
      padding: 8,
      textStyle: { color: "var(--rin-text)", fontSize: 12 },
      extraCssText:
        "box-sizing:border-box;border-radius:var(--rin-radius-md);box-shadow:var(--rin-shadow-lg);z-index:60;max-width:min(22rem, calc(100vw - 1.5rem));white-space:normal;",
      formatter: (params) => {
        const point = Array.isArray(params) ? params[0] : params;
        if (!point || chart.timestamps[point.dataIndex] === undefined) return "";
        const idx = point.dataIndex;
        const focus = highlightedId ?? (Array.isArray(params) ? undefined : point.seriesId);
        const rows = visible
          .map(({ source, color }) => {
            const value = source.values[idx] ?? 0;
            if (value === 0 && visible.length > 4 && source.id !== focus) return null;
            const selected = source.id === focus;
            const bg = selected
              ? "background:var(--rin-surface-muted);border-radius:4px;font-weight:600;"
              : "";
            return {
              rank: selected ? 0 : value > 0 ? 1 : 2,
              value,
              html:
                `<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:2px 4px;${bg}">` +
                `<span style="display:flex;align-items:center;min-width:0;overflow-wrap:anywhere;">${tooltipMarker(color)}${encodeHtml(source.name)}</span>` +
                `<span style="white-space:nowrap;font-variant-numeric:tabular-nums;">${encodeHtml(exactNumber.format(value))}</span>` +
                `</div>`,
            };
          })
          .filter((item): item is NonNullable<typeof item> => item !== null)
          .sort((a, b) => a.rank - b.rank || b.value - a.value)
          .map((item) => item.html);

        const ts = chart.timestamps[idx] ?? 0;
        const timeLabel = encodeHtml(shortDateTime.format(ts * 1000));
        return `<div style="font-weight:600;padding:0 4px 4px;border-bottom:1px solid var(--rin-border);margin-bottom:4px;">${timeLabel}</div>${rows.join("")}`;
      },
    },
    xAxis: {
      type: "category",
      boundaryGap: true,
      data: timestamps,
      axisLine: { lineStyle: { color: divider } },
      axisTick: { show: false },
      axisLabel: {
        color: subdued,
        fontSize: 11,
        hideOverlap: true,
        formatter: formatAxisTime,
      },
    },
    yAxis: {
      type: "value",
      min: 0,
      minInterval: logScale ? undefined : 1,
      splitNumber: 3,
      axisLabel: {
        color: subdued,
        fontSize: 11,
        formatter: (value) => {
          const raw = logScale ? Math.expm1(Number(value) * Math.LN10) : Number(value);
          return axisNumber.format(raw);
        },
      },
      splitLine: { lineStyle: { color: divider } },
    },
    series,
  };
}
