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

export type FreeTierResourceId =
  | "d1_rows_written"
  | "d1_rows_read"
  | "d1_storage_bytes"
  | "worker_requests"
  | "worker_cpu_p95_ms"
  | "r2_storage_bytes"
  | "r2_class_a_ops"
  | "r2_class_b_ops"
  | "queue_ops";

export type FreeTierResourceStatus = "ok" | "warn" | "critical";

export interface FreeTierResourceEntry {
  readonly id: FreeTierResourceId;
  readonly dailyUsage: number;
  readonly dailyLimit: number;
  readonly unit: "rows" | "bytes" | "requests" | "ms" | "ops";
  readonly usagePct: number;
  readonly status: FreeTierResourceStatus;
  readonly note?: string;
}

export interface FreeTierScenarioEntry {
  readonly id: string;
  readonly dailyCount: number;
  readonly d1RowsWrittenPerOp: number;
  readonly d1RowsReadPerOp: number;
  readonly r2ClassAPerOp: number;
  readonly r2ClassBPerOp: number;
  readonly queueOpsPerOp: number;
  readonly cpuMedianMs: number;
  readonly cpuP95Ms: number;
  readonly dailyD1RowsWritten: number;
  readonly dailyD1RowsRead: number;
  readonly dailyR2ClassAOps: number;
  readonly dailyR2ClassBOps: number;
  readonly dailyQueueOps: number;
}

export interface FreeTierWorkloadProfile {
  readonly publishedPosts: number;
  readonly locales: number;
  readonly pages: number;
  readonly tags: number;
  readonly comments: number;
  readonly moments: number;
  readonly friends: number;
  readonly mediaAssets: number;
  readonly mediaAssetAvgBytes: number;
  readonly edgeHitsPerDay: number;
  readonly edgeMissesPerDay: number;
  readonly visitsPerDay: number;
}

export interface FreeTierBudgetReport {
  readonly workload: FreeTierWorkloadProfile;
  readonly resources: readonly FreeTierResourceEntry[];
  readonly scenarios: readonly FreeTierScenarioEntry[];
  readonly d1TableMultipliers: Readonly<Record<string, number>>;
}

export interface BenchReport {
  readonly generatedAt: string;
  readonly bundles: readonly BundleSizeEntry[];
  readonly d1: readonly D1MetricEntry[];
  readonly latency: readonly LatencyMetricEntry[];
  readonly budget?: FreeTierBudgetReport;
}

export interface BenchSnapshot {
  readonly sha: string;
  readonly shortSha: string;
  readonly timestamp: string;
  readonly message: string;
  readonly ref: string;
  readonly report: BenchReport;
}

export interface BenchHistory {
  readonly schemaVersion: 1;
  readonly repo: string;
  readonly updatedAt: string;
  readonly entries: readonly BenchSnapshot[];
}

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

export function fmtKiB(bytes: number): string {
  return `${(bytes / 1024).toFixed(2)} KiB`;
}

export function fmtMs(ns: number): string {
  return `${(ns / 1_000_000).toFixed(2)} ms`;
}

export function fmtBytesAuto(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(2)} KiB`;
  return `${Math.round(bytes)} B`;
}

export function fmtResourceValue(value: number, unit: FreeTierResourceEntry["unit"]): string {
  if (unit === "bytes") return fmtBytesAuto(value);
  if (unit === "ms") return `${value.toFixed(2)} ms`;
  return Math.round(value).toLocaleString("en-US");
}

function fmtStatusBadge(status: FreeTierResourceStatus): string {
  if (status === "critical") return "🔴 critical";
  if (status === "warn") return "🟡 warn";
  return "🟢 ok";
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

  if (report.budget && report.budget.resources.length > 0) {
    lines.push("### Cloudflare Free-Tier Daily Budget");
    lines.push("| Resource | Daily Usage | Free-Tier Limit | Usage % | Status |");
    lines.push("| --- | ---: | ---: | ---: | --- |");
    for (const r of report.budget.resources) {
      const label = r.note ? `\`${r.id}\` (${r.note})` : `\`${r.id}\``;
      lines.push(
        `| ${label} | ${fmtResourceValue(r.dailyUsage, r.unit)} | ${fmtResourceValue(r.dailyLimit, r.unit)} | ${r.usagePct.toFixed(2)}% | ${fmtStatusBadge(r.status)} |`,
      );
    }
    lines.push("");
    if (report.budget.scenarios.length > 0) {
      lines.push("<details><summary>Per-scenario Daily Breakdown</summary>");
      lines.push("");
      lines.push(
        "| Scenario | /day | D1 Write/op | D1 Read/op | R2 A/op | R2 B/op | Queue/op | CPU p95 | Daily D1 Writes |",
      );
      lines.push("| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
      for (const s of report.budget.scenarios) {
        lines.push(
          `| \`${s.id}\` | ${s.dailyCount.toLocaleString("en-US")} | ${s.d1RowsWrittenPerOp.toFixed(1)} | ${s.d1RowsReadPerOp.toFixed(1)} | ${s.r2ClassAPerOp.toFixed(1)} | ${s.r2ClassBPerOp.toFixed(1)} | ${s.queueOpsPerOp.toFixed(1)} | ${s.cpuP95Ms.toFixed(2)} ms | ${Math.round(s.dailyD1RowsWritten).toLocaleString("en-US")} |`,
        );
      }
      lines.push("");
      lines.push("</details>");
      lines.push("");
    }
  }

  return lines.join("\n");
}
