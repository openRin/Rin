export interface BundleSizeEntry {
  readonly name: string;
  readonly category: "core" | "plugin";
  readonly rawBytes: number;
  readonly gzipBytes: number;
  readonly files: number;
}

export interface D1MetricEntry {
  readonly name: string;
  readonly roundtrips: number;
  readonly queries: number;
}

export interface LatencyStats {
  readonly median: number;
  readonly mean: number;
  readonly p25: number;
  readonly p75: number;
  readonly p95: number;
  readonly min: number;
  readonly max: number;
  readonly samples: number;
}

export interface LatencyMetricEntry {
  readonly name: string;
  readonly stats: LatencyStats;
}

export interface BenchReport {
  readonly generatedAt: string;
  readonly bundles: readonly BundleSizeEntry[];
  readonly d1: readonly D1MetricEntry[];
  readonly latency: readonly LatencyMetricEntry[];
}

export type BmfV1MeasureValue = Record<string, number>;
export type BmfV1Variant = { readonly measures: Record<string, BmfV1MeasureValue> };
export type BmfV1Output = Record<string, BmfV1Variant[]>;

export type BmfV0MeasureValue = {
  readonly value: number;
  readonly lower_value?: number;
  readonly upper_value?: number;
};
export type BmfV0Output = Record<string, Record<string, BmfV0MeasureValue>>;

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0]!;
  const pos = (sorted.length - 1) * p;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const weight = pos - lo;
  return sorted[lo]! * (1 - weight) + sorted[hi]! * weight;
}

export function computeLatencyStats(samplesNs: readonly number[]): LatencyStats {
  if (samplesNs.length === 0) {
    throw new Error("computeLatencyStats requires at least one sample");
  }
  const sorted = [...samplesNs].sort((a, b) => a - b);
  let sum = 0;
  for (const v of sorted) sum += v;
  const round = (n: number) => Math.round(n * 100) / 100;
  return {
    median: round(percentile(sorted, 0.5)),
    mean: round(sum / sorted.length),
    p25: round(percentile(sorted, 0.25)),
    p75: round(percentile(sorted, 0.75)),
    p95: round(percentile(sorted, 0.95)),
    min: round(sorted[0]!),
    max: round(sorted[sorted.length - 1]!),
    samples: sorted.length,
  };
}

export function toBmfV1(report: BenchReport): BmfV1Output {
  const out: BmfV1Output = {};
  for (const b of report.bundles) {
    out[b.name] = [
      {
        measures: {
          "raw-bytes": { value: b.rawBytes },
          "gzip-bytes": { value: b.gzipBytes },
        },
      },
    ];
  }
  for (const d of report.d1) {
    out[d.name] = [
      {
        measures: {
          "d1-roundtrips": { value: d.roundtrips },
          "d1-queries": { value: d.queries },
        },
      },
    ];
  }
  for (const l of report.latency) {
    out[l.name] = [
      {
        measures: {
          latency: {
            median: l.stats.median,
            mean: l.stats.mean,
            p25: l.stats.p25,
            p75: l.stats.p75,
            p95: l.stats.p95,
          },
        },
      },
    ];
  }
  return out;
}

export function toBmfV0(report: BenchReport): BmfV0Output {
  const out: BmfV0Output = {};
  for (const b of report.bundles) {
    out[b.name] = {
      "raw-bytes": { value: b.rawBytes },
      "gzip-bytes": { value: b.gzipBytes },
    };
  }
  for (const d of report.d1) {
    out[d.name] = {
      "d1-roundtrips": { value: d.roundtrips },
      "d1-queries": { value: d.queries },
    };
  }
  for (const l of report.latency) {
    out[l.name] = {
      latency: {
        value: l.stats.median,
        lower_value: l.stats.p25,
        upper_value: l.stats.p75,
      },
    };
  }
  return out;
}

function fmtKiB(bytes: number): string {
  return `${(bytes / 1024).toFixed(2)} KiB`;
}

function fmtMs(ns: number): string {
  return `${(ns / 1_000_000).toFixed(2)} ms`;
}

export function toMarkdownSummary(report: BenchReport): string {
  const lines: string[] = [];
  lines.push("## Rin Benchmark Summary");
  lines.push("");
  const core = report.bundles.filter((b) => b.category === "core");
  const plugins = report.bundles.filter((b) => b.category === "plugin");

  if (core.length > 0) {
    lines.push("### Core Bundles");
    lines.push("| Bundle | Files | Raw | Gzip |");
    lines.push("| --- | ---: | ---: | ---: |");
    for (const b of core) {
      lines.push(`| \`${b.name}\` | ${b.files} | ${fmtKiB(b.rawBytes)} | ${fmtKiB(b.gzipBytes)} |`);
    }
    lines.push("");
  }

  if (plugins.length > 0) {
    lines.push("### Built-in Plugins (Standalone Bundled)");
    lines.push("| Plugin | Outputs | Raw | Gzip |");
    lines.push("| --- | ---: | ---: | ---: |");
    for (const b of plugins) {
      lines.push(`| \`${b.name}\` | ${b.files} | ${fmtKiB(b.rawBytes)} | ${fmtKiB(b.gzipBytes)} |`);
    }
    lines.push("");
  }

  if (report.d1.length > 0) {
    lines.push("### D1 Roundtrips (Deterministic)");
    lines.push("| Route | Roundtrips | SQL Queries |");
    lines.push("| --- | ---: | ---: |");
    for (const d of report.d1) {
      lines.push(`| \`${d.name}\` | ${d.roundtrips} | ${d.queries} |`);
    }
    lines.push("");
  }

  if (report.latency.length > 0) {
    lines.push("### Runtime Latency (Median / IQR / p95)");
    lines.push("| Benchmark | Samples | Median | p25 | p75 | p95 |");
    lines.push("| --- | ---: | ---: | ---: | ---: | ---: |");
    for (const l of report.latency) {
      const s = l.stats;
      lines.push(
        `| \`${l.name}\` | ${s.samples} | ${fmtMs(s.median)} | ${fmtMs(s.p25)} | ${fmtMs(s.p75)} | ${fmtMs(s.p95)} |`,
      );
    }
    lines.push("");
  }

  return lines.join("\n");
}
