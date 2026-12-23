export type MetricKind = "bundle" | "d1" | "latency" | "budget" | "health";
export type YScaleMode = "smart" | "zero";
export type DeltaStatus = "baseline" | "unchanged" | "up" | "down";

export interface YAxisRange {
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly ticks: readonly number[];
  readonly truncated: boolean;
}

export interface DeltaClassification {
  readonly status: DeltaStatus;
  readonly delta: number;
  readonly pct: number | null;
}

export const SCALE_CONFIG = {
  intervals: 4,
  bundleMinSpanRatio: 0.2,
  bundleMinSpanBytes: 1024,
  latencyMinSpanRatio: 0.3,
  latencyMinSpanNs: 200_000,
  snapZeroRatio: 0.25,
  bundleDeadbandAbs: 128,
  bundleDeadbandSoftAbs: 512,
  bundleDeadbandSoftPct: 0.5,
  latencyDeadbandAbsNs: 50_000,
  latencyDeadbandPct: 5,
  healthRatioDeadband: 0.005,
  healthPctDeadband: 0.05,
} as const;

export function niceStep(rawStep: number): number {
  if (!Number.isFinite(rawStep) || rawStep <= 0) return 1;
  const pow = 10 ** Math.floor(Math.log10(rawStep));
  const norm = rawStep / pow;
  let nice = 10;
  if (norm <= 1) nice = 1;
  else if (norm <= 2) nice = 2;
  else if (norm <= 2.5) nice = 2.5;
  else if (norm <= 5) nice = 5;
  return nice * pow;
}

export function computeYAxisRange(
  values: readonly number[],
  kind: MetricKind,
  yMode: YScaleMode,
): YAxisRange {
  const n = SCALE_CONFIG.intervals;
  if (values.length === 0) {
    return { min: 0, max: n, step: 1, ticks: [0, 1, 2, 3, 4], truncated: false };
  }
  const dataMin = Math.min(...values);
  const dataMax = Math.max(...values);

  if (kind === "d1") {
    const targetMax = Math.max(n, Math.ceil(dataMax + 1));
    const step = Math.max(1, Math.ceil(targetMax / n));
    const max = step * n;
    return {
      min: 0,
      max,
      step,
      ticks: Array.from({ length: n + 1 }, (_, i) => i * step),
      truncated: false,
    };
  }

  if (kind === "budget" || kind === "health") {
    const rawMax = dataMax > 0 ? dataMax * 1.15 : 10;
    const rawMin =
      yMode === "smart" && dataMin > 0 && dataMax - dataMin < dataMax * 0.4
        ? Math.max(0, dataMin - (dataMax - dataMin) * 0.5)
        : 0;
    let step = niceStep((rawMax - rawMin) / n);
    const minV =
      yMode === "zero" || rawMin <= rawMax * SCALE_CONFIG.snapZeroRatio
        ? 0
        : Math.max(0, Math.floor(rawMin / step) * step);
    let maxV = minV + step * n;
    while (maxV < dataMax) {
      step = niceStep(step * 1.25);
      maxV = minV + step * n;
    }
    return {
      min: minV,
      max: maxV,
      step,
      ticks: Array.from({ length: n + 1 }, (_, i) => minV + i * step),
      truncated: minV > 0,
    };
  }

  const unitScale = kind === "bundle" ? 1024 : 1e6;
  const uMin = dataMin / unitScale;
  const uMax = dataMax / unitScale;
  const minSpan =
    kind === "bundle"
      ? Math.max(
          uMax * SCALE_CONFIG.bundleMinSpanRatio,
          SCALE_CONFIG.bundleMinSpanBytes / unitScale,
        )
      : Math.max(
          uMax * SCALE_CONFIG.latencyMinSpanRatio,
          SCALE_CONFIG.latencyMinSpanNs / unitScale,
        );

  let rawMin = 0;
  let rawMax = uMax > 0 ? uMax * 1.12 : 1;

  if (yMode === "smart" && uMax > 0) {
    const dataSpan = Math.max(0, uMax - uMin);
    const targetSpan = Math.max(dataSpan * 1.32, minSpan);
    const mid = (uMin + uMax) / 2;
    rawMin = Math.max(0, mid - targetSpan / 2);
    rawMax = Math.max(uMax, mid + targetSpan / 2);
    if (rawMin <= rawMax * SCALE_CONFIG.snapZeroRatio) {
      rawMin = 0;
    }
  }

  let stepU = niceStep((rawMax - rawMin) / n);
  let minU = Math.max(0, Math.floor(rawMin / stepU) * stepU);
  if (yMode === "zero" || minU <= rawMax * SCALE_CONFIG.snapZeroRatio) {
    minU = 0;
  }
  let maxU = minU + stepU * n;
  while (maxU < uMax) {
    stepU = niceStep(stepU * 1.25);
    minU = yMode === "zero" ? 0 : Math.max(0, Math.floor(rawMin / stepU) * stepU);
    if (minU <= rawMax * SCALE_CONFIG.snapZeroRatio) minU = 0;
    maxU = minU + stepU * n;
  }
  const min = minU * unitScale;
  const step = stepU * unitScale;
  const max = maxU * unitScale;
  const ticks = Array.from({ length: n + 1 }, (_, i) => (minU + i * stepU) * unitScale);
  return { min, max, step, ticks, truncated: min > 0 };
}

export function classifyDelta(
  curr: number,
  prev: number | null | undefined,
  kind: MetricKind,
): DeltaClassification {
  if (prev === null || prev === undefined) {
    return { status: "baseline", delta: 0, pct: null };
  }
  const delta = curr - prev;
  const pct = prev > 0 ? (delta / prev) * 100 : null;
  const absDelta = Math.abs(delta);
  const absPct = pct !== null ? Math.abs(pct) : Number.POSITIVE_INFINITY;

  let unchanged = false;
  if (kind === "d1" || kind === "health") {
    unchanged = delta === 0;
  } else if (kind === "budget") {
    unchanged = absDelta < 0.01 || absPct < 1;
  } else if (kind === "bundle") {
    unchanged =
      absDelta < SCALE_CONFIG.bundleDeadbandAbs ||
      (absDelta < SCALE_CONFIG.bundleDeadbandSoftAbs &&
        absPct < SCALE_CONFIG.bundleDeadbandSoftPct);
  } else {
    unchanged =
      absDelta < SCALE_CONFIG.latencyDeadbandAbsNs || absPct < SCALE_CONFIG.latencyDeadbandPct;
  }

  if (unchanged) {
    return { status: "unchanged", delta, pct };
  }
  return { status: delta > 0 ? "up" : "down", delta, pct };
}
