import {
  type ChartBarRect,
  type ChartBucketColumn,
  type ChartBuildOptions,
  type ChartHitResult,
  type ChartLayout,
  type ChartRect,
  type ChartSize,
  type ChartTheme,
  type ChartXTick,
  type ChartYTick,
  chartSeriesColor,
  computeNiceTicks,
  supportsLogScale,
  toLogValue,
  type VisibleChartSeries,
} from "./chart-scale.ts";
import type { DashboardChart } from "./model.ts";

export type { ChartLayout };

export type MeasureTextFn = (text: string) => number;
const defaultMeasureText: MeasureTextFn = (text) => text.length * 6.5;

interface BarGroup {
  stacked: boolean;
  items: VisibleChartSeries[];
}

function groupVisibleSeries(visible: VisibleChartSeries[]): BarGroup[] {
  const groups: BarGroup[] = [];
  const stackMap = new Map<string, BarGroup>();
  for (const item of visible) {
    const stackKey = item.source.stack;
    if (!stackKey) {
      groups.push({ stacked: false, items: [item] });
      continue;
    }
    let group = stackMap.get(stackKey);
    if (!group) {
      group = { stacked: true, items: [] };
      stackMap.set(stackKey, group);
      groups.push(group);
    }
    group.items.push(item);
  }
  return groups;
}

export interface XTickDrawBox {
  left: number;
  right: number;
  drawX: number;
  align: "left" | "center" | "right";
}

export const MIN_X_TICK_GAP = 14;

export function resolveXTickDrawBox(
  x: number,
  width: number,
  plotLeft: number,
  plotRight: number,
): XTickDrawBox {
  const halfW = width / 2;
  if (x - halfW < plotLeft) {
    return { left: plotLeft, right: plotLeft + width, drawX: plotLeft, align: "left" };
  }
  if (x + halfW > plotRight) {
    return { left: plotRight - width, right: plotRight, drawX: plotRight, align: "right" };
  }
  return { left: x - halfW, right: x + halfW, drawX: x, align: "center" };
}

function buildXTicks(
  timestamps: readonly number[],
  columns: readonly ChartBucketColumn[],
  plot: ChartRect,
  locale: string,
  measureText: MeasureTextFn,
): ChartXTick[] {
  const firstTs = timestamps[0] ?? 0;
  const secondTs = timestamps[1];
  const lastTs = timestamps.at(-1) ?? firstTs;
  const sameDay =
    new Date(firstTs * 1000).toDateString() === new Date(lastTs * 1000).toDateString();
  const isDailyBuckets = secondTs !== undefined && secondTs - firstTs >= 86400;
  const fmt = new Intl.DateTimeFormat(
    locale,
    sameDay
      ? { hour: "2-digit", minute: "2-digit" }
      : isDailyBuckets
        ? { month: "2-digit", day: "2-digit" }
        : { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" },
  );
  const labels = timestamps.map((ts) => fmt.format(ts * 1000));
  const widths = labels.map((lbl) => measureText(lbl));
  const maxLabelW = widths.reduce((acc, w) => Math.max(acc, w), 0);
  const minSpacing = maxLabelW + 16;
  const colWidth = columns[0]?.width ?? 1;
  let step = Math.max(1, Math.ceil(minSpacing / Math.max(colWidth, 1)));

  const firstCol = columns[0];
  const firstWidth = widths[0] ?? 0;
  if (firstCol && timestamps.length > 1) {
    const box0 = resolveXTickDrawBox(firstCol.centerX, firstWidth, plot.left, plot.right);
    while (step < timestamps.length) {
      const nextCol = columns[step];
      const nextWidth = widths[step] ?? 0;
      if (!nextCol) break;
      const boxNext = resolveXTickDrawBox(nextCol.centerX, nextWidth, plot.left, plot.right);
      if (boxNext.left >= box0.right + MIN_X_TICK_GAP) break;
      step += 1;
    }
  }

  const ticks: ChartXTick[] = [];
  let lastRight = -Infinity;
  for (let i = 0; i < timestamps.length; i += step) {
    const col = columns[i];
    const label = labels[i];
    const width = widths[i] ?? 0;
    if (!col || label === undefined) continue;
    const box = resolveXTickDrawBox(col.centerX, width, plot.left, plot.right);
    if (ticks.length === 0 || box.left >= lastRight + MIN_X_TICK_GAP) {
      ticks.push({ index: i, timestamp: col.timestamp, label, x: col.centerX });
      lastRight = box.right;
    }
  }
  return ticks;
}

function buildBars(
  groups: readonly BarGroup[],
  columns: readonly ChartBucketColumn[],
  plot: ChartRect,
  logScale: boolean,
  highlightedId: string | undefined,
  valueToY: (value: number) => number,
): ChartBarRect[] {
  if (groups.length === 0 || columns.length === 0) return [];
  const slotCount = groups.length;
  const colWidth = columns[0]?.width ?? 1;
  const maxW = groups.some((g) => g.stacked) ? 28 : 24;
  const avail = Math.max(2, colWidth * 0.68);
  const barW = Math.max(1, Math.min(maxW, avail / (slotCount + Math.max(0, slotCount - 1) * 0.2)));
  const gapW =
    slotCount > 1
      ? Math.min(barW * 0.2, Math.max(0, (avail - barW * slotCount) / (slotCount - 1)))
      : 0;
  const clusterW = barW * slotCount + gapW * Math.max(0, slotCount - 1);
  const bars: ChartBarRect[] = [];

  for (let i = 0; i < columns.length; i += 1) {
    const col = columns[i];
    if (!col) continue;
    const clusterLeft = col.x + (col.width - clusterW) / 2;
    for (let g = 0; g < slotCount; g += 1) {
      const group = groups[g];
      if (!group) continue;
      const barX = clusterLeft + g * (barW + gapW);
      let topIdx = -1;
      for (let k = group.items.length - 1; k >= 0; k -= 1) {
        if ((group.items[k]?.source.values[i] ?? 0) > 0) {
          topIdx = k;
          break;
        }
      }
      if (topIdx < 0) continue;

      let acc = 0;
      for (let k = 0; k <= topIdx; k += 1) {
        const item = group.items[k];
        const raw = item?.source.values[i];
        if (!item || raw == null || raw <= 0) continue;
        const yBottom = valueToY(acc);
        acc += logScale ? toLogValue(raw) : raw;
        const yTop = valueToY(acc);
        const barH = Math.max(1, yBottom - yTop);
        const rectY = Math.max(plot.top, Math.min(yTop, yBottom - barH));
        bars.push({
          seriesId: item.source.id,
          seriesName: item.source.name,
          color: item.color,
          bucketIndex: i,
          value: raw,
          x: barX,
          y: rectY,
          width: barW,
          height: Math.min(barH, plot.bottom - rectY),
          opacity: highlightedId !== undefined && item.source.id !== highlightedId ? 0.22 : 1,
          roundTop: k === topIdx,
        });
      }
    }
  }
  return bars;
}

export function computeChartLayout(
  chart: DashboardChart,
  hidden: ReadonlySet<string>,
  theme: ChartTheme,
  options: ChartBuildOptions,
  size: ChartSize,
  measureText: MeasureTextFn = defaultMeasureText,
): ChartLayout {
  const width = Math.max(0, size.width);
  const height = Math.max(0, size.height);
  const logScale = options.scale === "log" && supportsLogScale(chart, hidden);
  const visibleSeries: VisibleChartSeries[] = chart.series.flatMap((source, index) =>
    hidden.has(source.id) ? [] : [{ source, color: chartSeriesColor(theme, source, index) }],
  );
  const highlightedId = visibleSeries.find(({ source }) => source.id === options.highlightedId)
    ?.source.id;

  const emptyPlot: ChartRect = { left: 0, top: 0, right: width, bottom: height, width, height };
  if (width <= 0 || height <= 0 || chart.timestamps.length === 0) {
    return {
      width,
      height,
      plot: emptyPlot,
      yMax: 0,
      logScale,
      yTicks: [],
      xTicks: [],
      columns: [],
      bars: [],
      visibleSeries,
      highlightedId,
    };
  }

  const groups = groupVisibleSeries(visibleSeries);
  let maxRaw = 0;
  for (let i = 0; i < chart.timestamps.length; i += 1) {
    for (const group of groups) {
      let sum = 0;
      for (const { source } of group.items) {
        const val = source.values[i];
        if (val != null && val > 0) sum += val;
      }
      if (sum > maxRaw) maxRaw = sum;
    }
  }

  const axisNumber = new Intl.NumberFormat(options.locale, {
    notation: "compact",
    maximumFractionDigits: 1,
  });
  const { max: yMax, ticks: rawYTicks } = computeNiceTicks(maxRaw, { logScale, targetSplits: 3 });
  const yLabels = rawYTicks.map((tick) => axisNumber.format(tick.rawValue));
  const maxYLabelW = yLabels.reduce((acc, label) => Math.max(acc, measureText(label)), 0);

  const padLeft = Math.max(28, Math.ceil(maxYLabelW) + 12);
  const plotW = Math.max(1, width - padLeft - 12);
  const plotH = Math.max(1, height - 10 - 24);
  const plot: ChartRect = {
    left: padLeft,
    top: 10,
    right: padLeft + plotW,
    bottom: 10 + plotH,
    width: plotW,
    height: plotH,
  };
  const valueToY = (value: number): number =>
    yMax <= 0 ? plot.bottom : plot.bottom - Math.max(0, Math.min(1, value / yMax)) * plot.height;

  const yTicks: ChartYTick[] = rawYTicks.map((tick, idx) => ({
    ...tick,
    label: yLabels[idx] ?? String(tick.rawValue),
    y: valueToY(tick.value),
  }));
  const colWidth = plot.width / chart.timestamps.length;
  const columns: ChartBucketColumn[] = chart.timestamps.map((timestamp, index) => {
    const x = plot.left + index * colWidth;
    return { index, timestamp, x, width: colWidth, centerX: x + colWidth / 2 };
  });

  return {
    width,
    height,
    plot,
    yMax,
    logScale,
    yTicks,
    xTicks: buildXTicks(chart.timestamps, columns, plot, options.locale, measureText),
    columns,
    bars: buildBars(groups, columns, plot, logScale, highlightedId, valueToY),
    visibleSeries,
    highlightedId,
  };
}

export function hitTestChart(
  layout: ChartLayout,
  pointerX: number,
  pointerY: number,
): ChartHitResult | null {
  const { plot, columns, bars } = layout;
  if (
    columns.length === 0 ||
    pointerX < plot.left ||
    pointerX > plot.right ||
    pointerY < plot.top ||
    pointerY > plot.bottom
  ) {
    return null;
  }

  const colWidth = plot.width / columns.length;
  const bucketIndex = Math.max(
    0,
    Math.min(columns.length - 1, Math.floor((pointerX - plot.left) / Math.max(colWidth, 1e-6))),
  );
  let seriesId: string | null = null;
  for (let i = bars.length - 1; i >= 0; i -= 1) {
    const bar = bars[i];
    if (
      bar &&
      bar.bucketIndex === bucketIndex &&
      pointerX >= bar.x - 2 &&
      pointerX <= bar.x + bar.width + 2 &&
      pointerY >= bar.y - 2 &&
      pointerY <= bar.y + bar.height + 2
    ) {
      seriesId = bar.seriesId;
      break;
    }
  }
  return { bucketIndex, seriesId };
}
