import { describe, expect, test } from "bun:test";
import {
  buildInitialHiddenSeries,
  clearChartSeries,
  filterLegendSeries,
  selectAllChartSeries,
  soloChartSeries,
} from "../chart-legend.ts";
import {
  buildCalendarMonths,
  formatCompactBytes,
  formatRegionLabel,
  isGranularityAvailable,
  validateTimeWindow,
} from "../model.ts";

describe("analytics-insights admin model helpers", () => {
  test("validates custom time windows", () => {
    const nowMs = new Date("2026-12-16T12:00:00").getTime();
    expect(validateTimeWindow("", "", nowMs)).toEqual({ errorKey: "errRequired" });
    expect(validateTimeWindow("2026-12-16T10:00:00", "2026-12-16T09:00:00", nowMs)).toEqual({
      errorKey: "errOrder",
    });
    expect(validateTimeWindow("2026-12-16T10:00:00", "2026-12-16T13:00:00", nowMs)).toEqual({
      errorKey: "errFuture",
    });
    expect(validateTimeWindow("2025-12-01T10:00:00", "2026-12-16T10:00:00", nowMs)).toEqual({
      errorKey: "errMaxSpan",
    });

    const valid = validateTimeWindow("2026-12-15T10:00:00", "2026-12-16T10:00:00", nowMs);
    expect("window" in valid).toBe(true);
  });

  test("builds dual calendar months and checks granularity availability", () => {
    const months = buildCalendarMonths(
      new Date("2026-12-01T00:00:00"),
      new Date("2026-12-16T00:00:00"),
    );
    expect(months).toHaveLength(2);
    expect(months[0]?.days).toHaveLength(42);
    expect(months[1]?.days).toHaveLength(42);

    expect(isGranularityAvailable("30d", "5m")).toBe(false);
    expect(isGranularityAvailable("24h", "5m")).toBe(true);
    expect(isGranularityAvailable("30d", "1d")).toBe(true);
  });

  test("formats region labels and compact bytes", () => {
    expect(formatRegionLabel("unknown", "zh-CN", "未知")).toBe("未知");
    expect(formatRegionLabel("TOR", "en", "Unknown")).toBe("Tor");
    expect(formatRegionLabel("JP:13", "en", "Unknown")).toContain("13");
    expect(formatCompactBytes(2048)).toBe("2.0 KB");
  });

  test("manages chart legend visibility", () => {
    const series = Array.from({ length: 8 }, (_, idx) => ({
      id: `s${idx}`,
      name: `Series ${idx}`,
      values: [idx + 1],
    }));
    const initial = buildInitialHiddenSeries(series, 6);
    expect(initial.size).toBe(2);
    expect(filterLegendSeries(series, "Series 3")).toHaveLength(1);

    const solo = soloChartSeries(series, initial, "s0", 6);
    expect(solo.size).toBe(7);
    expect(selectAllChartSeries().size).toBe(0);
    expect(clearChartSeries(series).size).toBe(8);
  });

  test("formats referer display safely and includes referer in GROUP_BY_KEYS", async () => {
    const { formatRefererDisplay, GROUP_BY_KEYS } = await import("../model.ts");
    expect(GROUP_BY_KEYS).toContain("referer");
    expect(formatRefererDisplay("")).toEqual({ kind: "direct", label: "" });
    expect(formatRefererDisplay("/post/a")).toEqual({ kind: "internal", label: "/post/a" });
    expect(formatRefererDisplay("/\\evil.com")).toEqual({ kind: "direct", label: "" });
    expect(formatRefererDisplay("javascript:alert(1)")).toEqual({ kind: "direct", label: "" });
    expect(
      formatRefererDisplay("https://user:pass@www.github.com/openRin/Rin?token=secret#frag"),
    ).toEqual({
      kind: "external",
      label: "github.com/openRin/Rin",
      href: "https://www.github.com/openRin/Rin",
    });
  });
});
