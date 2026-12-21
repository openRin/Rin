import { describe, expect, test } from "bun:test";
import {
  computeChartLayout,
  hitTestChart,
  MIN_X_TICK_GAP,
  resolveXTickDrawBox,
} from "../chart-layout.ts";
import {
  buildTooltipData,
  chartSeriesColor,
  computeNiceTicks,
  supportsLogScale,
  toLogValue,
} from "../chart-scale.ts";
import type { DashboardChart } from "../model.ts";

const BASE_TS = 1765843200; // 2025-12-16 00:00:00 UTC

describe("analytics-insights canvas chart scale & ticks", () => {
  test("computes clean integer linear Y-axis ticks", () => {
    expect(computeNiceTicks(0, { logScale: false }).ticks.map((t) => t.rawValue)).toEqual([
      0, 1, 2, 3,
    ]);
    expect(computeNiceTicks(1, { logScale: false }).ticks.map((t) => t.rawValue)).toEqual([0, 1]);
    expect(computeNiceTicks(5, { logScale: false }).ticks.map((t) => t.rawValue)).toEqual([
      0, 2, 4, 6,
    ]);
    expect(computeNiceTicks(42, { logScale: false }).ticks.map((t) => t.rawValue)).toEqual([
      0, 20, 40, 60,
    ]);

    const large = computeNiceTicks(1234, { logScale: false });
    expect(large.max).toBe(1500);
    expect(large.ticks.map((t) => t.rawValue)).toEqual([0, 500, 1000, 1500]);
  });

  test("computes clean monotonic log-scale Y-axis ticks", () => {
    const emptyLog = computeNiceTicks(0, { logScale: true });
    expect(emptyLog.ticks.map((t) => t.rawValue)).toEqual([0, 1, 3, 10]);

    const smallLog = computeNiceTicks(25, { logScale: true });
    expect(smallLog.ticks.map((t) => t.rawValue)).toEqual([0, 3, 10, 30]);

    const midLog = computeNiceTicks(250, { logScale: true });
    expect(midLog.ticks.map((t) => t.rawValue)).toEqual([0, 10, 100, 300]);
    expect(midLog.max).toBeCloseTo(toLogValue(300), 6);

    const hugeLog = computeNiceTicks(1_500_000, { logScale: true });
    expect(hugeLog.ticks.length).toBeLessThanOrEqual(6);
    expect(hugeLog.ticks[0]?.rawValue).toBe(0);
    expect(hugeLog.ticks.at(-1)?.rawValue).toBeGreaterThanOrEqual(1_500_000);
    for (let i = 1; i < hugeLog.ticks.length; i += 1) {
      expect(hugeLog.ticks[i]!.value).toBeGreaterThan(hugeLog.ticks[i - 1]!.value);
    }
  });

  test("checks log scale eligibility and series colors", () => {
    const stacked: DashboardChart = {
      timestamps: [BASE_TS, BASE_TS + 3600],
      series: [
        { id: "a", name: "A", stack: "visits", values: [10, 20] },
        { id: "b", name: "B", stack: "visits", values: [5, 8] },
      ],
    };
    expect(supportsLogScale(stacked, new Set())).toBe(false);
    expect(supportsLogScale(stacked, new Set(["b"]))).toBe(true);

    const zeros: DashboardChart = {
      timestamps: [BASE_TS],
      series: [{ id: "a", name: "A", values: [0] }],
    };
    expect(supportsLogScale(zeros, new Set())).toBe(false);

    expect(
      chartSeriesColor("light", { id: "o", name: "Other", values: [], isOther: true }, 0),
    ).toBe("#94a3b8");
    expect(chartSeriesColor("dark", { id: "o", name: "Other", values: [], isOther: true }, 0)).toBe(
      "#71717a",
    );
  });
});

describe("analytics-insights canvas chart layout & hit-testing", () => {
  test("maps stacked bars vertically with top rounding and highlight dimming", () => {
    const chart: DashboardChart = {
      timestamps: [BASE_TS, BASE_TS + 3600, BASE_TS + 7200],
      series: [
        { id: "s1", name: "Home", stack: "visits", values: [10, 0, 30] },
        { id: "s2", name: "Blog", stack: "visits", values: [20, 15, 0] },
      ],
    };
    const layout = computeChartLayout(
      chart,
      new Set(),
      "light",
      { locale: "en-US", scale: "linear", highlightedId: "s1" },
      { width: 400, height: 220 },
    );

    expect(layout.columns).toHaveLength(3);
    expect(layout.yMax).toBeGreaterThanOrEqual(30);

    // Bucket 0 has s1 (10) stacked below s2 (20)
    const b0 = layout.bars.filter((bar) => bar.bucketIndex === 0);
    expect(b0).toHaveLength(2);
    const [lower, upper] = b0;
    expect(lower?.seriesId).toBe("s1");
    expect(upper?.seriesId).toBe("s2");
    expect(lower?.roundTop).toBe(false);
    expect(upper?.roundTop).toBe(true);
    expect(upper!.y + upper!.height).toBeCloseTo(lower!.y, 1);
    expect(lower?.opacity).toBe(1);
    expect(upper?.opacity).toBe(0.22);

    // Bucket 2 only has s1 positive -> s1 gets roundTop
    const b2 = layout.bars.filter((bar) => bar.bucketIndex === 2);
    expect(b2).toHaveLength(1);
    expect(b2[0]?.roundTop).toBe(true);
  });

  test("thins dense X-axis labels so they never overlap", () => {
    const timestamps = Array.from({ length: 48 }, (_, i) => BASE_TS + i * 3600);
    const chart: DashboardChart = {
      timestamps,
      series: [{ id: "v", name: "Visits", values: timestamps.map((_, i) => i + 1) }],
    };
    const fixedMeasure = (text: string) => text.length * 7;
    const layout = computeChartLayout(
      chart,
      new Set(),
      "dark",
      { locale: "en-US", scale: "linear" },
      { width: 320, height: 220 },
      fixedMeasure,
    );

    expect(layout.xTicks.length).toBeGreaterThan(0);
    expect(layout.xTicks.length).toBeLessThan(12);
    for (let i = 1; i < layout.xTicks.length; i += 1) {
      const prev = layout.xTicks[i - 1]!;
      const curr = layout.xTicks[i]!;
      const prevBox = resolveXTickDrawBox(
        prev.x,
        fixedMeasure(prev.label),
        layout.plot.left,
        layout.plot.right,
      );
      const currBox = resolveXTickDrawBox(
        curr.x,
        fixedMeasure(curr.label),
        layout.plot.left,
        layout.plot.right,
      );
      expect(currBox.left).toBeGreaterThanOrEqual(prevBox.right + MIN_X_TICK_GAP);
    }
  });

  test("never overlaps edge-clamped cross-day X-axis labels across widths", () => {
    // Starts at 21:00 UTC to mirror cross-day hourly labels like "12/20 21:00" & "12/21 02:00"
    const startTs = BASE_TS + 21 * 3600;
    const measure = (text: string) => text.length * 7;
    for (const bucketCount of [24, 48]) {
      const timestamps = Array.from({ length: bucketCount }, (_, i) => startTs + i * 3600);
      const chart: DashboardChart = {
        timestamps,
        series: [{ id: "v", name: "Visits", values: timestamps.map((_, i) => (i % 7) + 1) }],
      };
      for (const width of [240, 320, 400, 480, 560, 640, 800]) {
        const layout = computeChartLayout(
          chart,
          new Set(),
          "light",
          { locale: "zh-CN", scale: "linear" },
          { width, height: 220 },
          measure,
        );
        expect(layout.xTicks.length).toBeGreaterThan(0);
        for (let i = 1; i < layout.xTicks.length; i += 1) {
          const prev = layout.xTicks[i - 1]!;
          const curr = layout.xTicks[i]!;
          const prevBox = resolveXTickDrawBox(
            prev.x,
            measure(prev.label),
            layout.plot.left,
            layout.plot.right,
          );
          const currBox = resolveXTickDrawBox(
            curr.x,
            measure(curr.label),
            layout.plot.left,
            layout.plot.right,
          );
          expect(currBox.left).toBeGreaterThanOrEqual(prevBox.right + MIN_X_TICK_GAP);
        }
      }
    }
  });

  test("hit-tests buckets and specific bar segments, and builds sorted tooltips", () => {
    const chart: DashboardChart = {
      timestamps: [BASE_TS, BASE_TS + 3600],
      series: [
        { id: "s1", name: "Alpha", stack: "visits", values: [5, 10] },
        { id: "s2", name: "Beta", stack: "visits", values: [25, 0] },
        { id: "s3", name: "Gamma", stack: "visits", values: [0, 0] },
        { id: "s4", name: "Delta", stack: "visits", values: [0, 0] },
        { id: "s5", name: "Epsilon", stack: "visits", values: [0, 0] },
      ],
    };
    const layout = computeChartLayout(
      chart,
      new Set(),
      "light",
      { locale: "en-US", scale: "linear" },
      { width: 400, height: 220 },
    );

    // Outside plot returns null
    expect(hitTestChart(layout, 2, 100)).toBeNull();
    expect(hitTestChart(layout, 200, 218)).toBeNull();

    // Hit directly on s1 bar in bucket 0
    const s1Bar = layout.bars.find((b) => b.bucketIndex === 0 && b.seriesId === "s1")!;
    const hit = hitTestChart(layout, s1Bar.x + s1Bar.width / 2, s1Bar.y + s1Bar.height / 2);
    expect(hit).toEqual({ bucketIndex: 0, seriesId: "s1" });

    // Tooltip prioritizes hovered/selected series first, hides zero rows when >4 visible, and reports bucket total
    const tip = buildTooltipData(chart, layout.visibleSeries, layout.highlightedId, hit!, "en-US");
    expect(tip).not.toBeNull();
    expect(tip?.totalLabel).toBe("30");
    expect(tip?.rows.map((r) => r.id)).toEqual(["s1", "s2"]);
    expect(tip?.rows[0]?.selected).toBe(true);
    expect(tip?.rows[1]?.selected).toBe(false);
  });

  test("handles empty, zero-size, single-point, and all-hidden edge cases cleanly", () => {
    const emptyChart: DashboardChart = { timestamps: [], series: [] };
    const emptyLayout = computeChartLayout(
      emptyChart,
      new Set(),
      "light",
      { locale: "en-US" },
      { width: 400, height: 220 },
    );
    expect(emptyLayout.bars).toEqual([]);
    expect(emptyLayout.columns).toEqual([]);
    expect(hitTestChart(emptyLayout, 100, 100)).toBeNull();

    const singleChart: DashboardChart = {
      timestamps: [BASE_TS],
      series: [{ id: "only", name: "Visits", values: [12] }],
    };
    const zeroSize = computeChartLayout(
      singleChart,
      new Set(),
      "light",
      { locale: "en-US" },
      { width: 0, height: 0 },
    );
    expect(zeroSize.bars).toEqual([]);

    const singleLayout = computeChartLayout(
      singleChart,
      new Set(),
      "light",
      { locale: "en-US" },
      { width: 400, height: 220 },
    );
    expect(singleLayout.columns).toHaveLength(1);
    expect(singleLayout.xTicks).toHaveLength(1);
    expect(singleLayout.bars).toHaveLength(1);
    expect(singleLayout.bars[0]!.width).toBeLessThanOrEqual(24);
    const singleHit = hitTestChart(
      singleLayout,
      singleLayout.columns[0]!.centerX,
      singleLayout.plot.top + 20,
    );
    expect(singleHit?.bucketIndex).toBe(0);

    const allHidden = computeChartLayout(
      singleChart,
      new Set(["only"]),
      "light",
      { locale: "en-US" },
      { width: 400, height: 220 },
    );
    expect(allHidden.bars).toEqual([]);
    expect(allHidden.yTicks.length).toBeGreaterThan(0);
    expect(
      buildTooltipData(
        singleChart,
        allHidden.visibleSeries,
        undefined,
        { bucketIndex: 0, seriesId: null },
        "en-US",
      ),
    ).toBeNull();
  });
});
