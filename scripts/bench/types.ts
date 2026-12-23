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
  readonly queueCpuP95Ms?: number;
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

export interface CodeHealthSummary {
  readonly srcFiles: number;
  readonly srcLoc: number;
  readonly testFiles: number;
  readonly testLoc: number;
  readonly testSrcRatio: number;
  readonly churnWindowDays: number;
}

export interface CodeHealthHotspot {
  readonly file: string;
  readonly score: number;
  readonly churn: number;
  readonly loc: number;
  readonly branches: number;
}

export interface CodeHealthSubsystem {
  readonly subsystem: string;
  readonly files: number;
  readonly tinyFiles: number;
  readonly loc: number;
  readonly branches: number;
  readonly churn: number;
  readonly score: number;
}

export interface CrossPluginPattern {
  readonly pattern: string;
  readonly count: number;
  readonly totalLoc: number;
  readonly files: readonly string[];
}

export interface KnipTopFile {
  readonly file: string;
  readonly issues: number;
  readonly kinds: readonly string[];
}

export interface KnipSummary {
  readonly available: boolean;
  readonly error?: string;
  readonly totalIssues: number;
  readonly unusedFiles: number;
  readonly unusedExports: number;
  readonly unusedTypes: number;
  readonly unusedDeps: number;
  readonly unlistedDeps: number;
  readonly duplicates: number;
  readonly topFiles: readonly KnipTopFile[];
}

export interface JscpdCloneSummary {
  readonly firstFile: string;
  readonly firstStartLine: number;
  readonly firstEndLine: number;
  readonly secondFile: string;
  readonly secondStartLine: number;
  readonly secondEndLine: number;
  readonly lines: number;
}

export interface JscpdSummary {
  readonly available: boolean;
  readonly error?: string;
  readonly clones: number;
  readonly duplicatedLines: number;
  readonly totalLines: number;
  readonly percentage: number;
  readonly topClones: readonly JscpdCloneSummary[];
}

export interface CodeHealthReport {
  readonly summary: CodeHealthSummary;
  readonly hotspots: readonly CodeHealthHotspot[];
  readonly subsystems?: readonly CodeHealthSubsystem[];
  readonly crossPluginPatterns?: readonly CrossPluginPattern[];
  readonly knip: KnipSummary;
  readonly jscpd: JscpdSummary;
}

export interface BenchReport {
  readonly generatedAt: string;
  readonly bundles: readonly BundleSizeEntry[];
  readonly d1: readonly D1MetricEntry[];
  readonly latency: readonly LatencyMetricEntry[];
  readonly budget?: FreeTierBudgetReport;
  readonly codeHealth?: CodeHealthReport;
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

  if (report.codeHealth) {
    const ch = report.codeHealth;
    const s = ch.summary;
    lines.push("### Code Health & Entropy");
    lines.push("| Metric | Value |");
    lines.push("| --- | ---: |");
    lines.push(`| Source LOC (${s.srcFiles} files) | ${s.srcLoc.toLocaleString("en-US")} |`);
    lines.push(`| Test LOC (${s.testFiles} files) | ${s.testLoc.toLocaleString("en-US")} |`);
    lines.push(`| Test / Source Ratio | ${s.testSrcRatio.toFixed(3)}× |`);
    if (ch.jscpd.available) {
      lines.push(`| jscpd Duplication % | ${ch.jscpd.percentage.toFixed(2)}% |`);
      lines.push(
        `| jscpd Clones | ${ch.jscpd.clones.toLocaleString("en-US")} (${ch.jscpd.duplicatedLines.toLocaleString("en-US")} lines) |`,
      );
    } else {
      lines.push(`| jscpd | unavailable (${ch.jscpd.error ?? "unknown"}) |`);
    }
    if (ch.knip.available) {
      lines.push(`| knip Total Issues | ${ch.knip.totalIssues.toLocaleString("en-US")} |`);
      lines.push(`| knip Unused Files | ${ch.knip.unusedFiles.toLocaleString("en-US")} |`);
      lines.push(
        `| knip Unused Exports & Types | ${(ch.knip.unusedExports + ch.knip.unusedTypes).toLocaleString("en-US")} |`,
      );
      lines.push(
        `| knip Unused / Unlisted Deps | ${(ch.knip.unusedDeps + ch.knip.unlistedDeps).toLocaleString("en-US")} |`,
      );
    } else {
      lines.push(`| knip | unavailable (${ch.knip.error ?? "unknown"}) |`);
    }
    lines.push("");

    if (ch.hotspots.length > 0) {
      lines.push(
        `<details><summary>Top ${ch.hotspots.length} Churn × LOC Hotspots (${s.churnWindowDays}d)</summary>`,
      );
      lines.push("");
      lines.push("| File | Score | Churn | LOC | Branches |");
      lines.push("| --- | ---: | ---: | ---: | ---: |");
      for (const h of ch.hotspots) {
        lines.push(
          `| \`${h.file}\` | ${h.score.toLocaleString("en-US")} | ${h.churn} | ${h.loc} | ${h.branches} |`,
        );
      }
      lines.push("");
      lines.push("</details>");
      lines.push("");
    }

    if (ch.subsystems && ch.subsystems.length > 0) {
      lines.push(
        `<details><summary>Top ${ch.subsystems.length} High-Entropy Subsystems (L2 Targets)</summary>`,
      );
      lines.push("");
      lines.push("| Subsystem | Score | Files (<80L) | LOC | Branches | Churn |");
      lines.push("| --- | ---: | ---: | ---: | ---: | ---: |");
      for (const sub of ch.subsystems) {
        lines.push(
          `| \`${sub.subsystem}\` | ${sub.score.toLocaleString("en-US")} | ${sub.files} (${sub.tinyFiles}) | ${sub.loc.toLocaleString("en-US")} | ${sub.branches.toLocaleString("en-US")} | ${sub.churn} |`,
        );
      }
      lines.push("");
      lines.push("</details>");
      lines.push("");
    }

    if (ch.crossPluginPatterns && ch.crossPluginPatterns.length > 0) {
      lines.push(
        `<details><summary>Top ${ch.crossPluginPatterns.length} Cross-Plugin Boilerplate Clusters (L3 Targets)</summary>`,
      );
      lines.push("");
      lines.push("| Pattern | Files | Total LOC | Sample |");
      lines.push("| --- | ---: | ---: | --- |");
      for (const pat of ch.crossPluginPatterns) {
        const shown = pat.files.slice(0, 3).map((f) => `\`${f}\``);
        const extra = pat.count - shown.length;
        const sample = extra > 0 ? `${shown.join(", ")} (+${extra})` : shown.join(", ");
        lines.push(
          `| \`${pat.pattern}\` | ${pat.count} | ${pat.totalLoc.toLocaleString("en-US")} | ${sample} |`,
        );
      }
      lines.push("");
      lines.push("</details>");
      lines.push("");
    }

    if (
      (ch.knip.available && ch.knip.topFiles.length > 0) ||
      (ch.jscpd.available && ch.jscpd.topClones.length > 0)
    ) {
      lines.push("<details><summary>Top knip & jscpd Findings</summary>");
      lines.push("");
      if (ch.knip.available && ch.knip.topFiles.length > 0) {
        lines.push("#### knip Top Files");
        lines.push("| File | Issues | Kinds |");
        lines.push("| --- | ---: | --- |");
        for (const f of ch.knip.topFiles) {
          lines.push(`| \`${f.file}\` | ${f.issues} | ${f.kinds.join(", ")} |`);
        }
        lines.push("");
      }
      if (ch.jscpd.available && ch.jscpd.topClones.length > 0) {
        lines.push("#### jscpd Top Clones");
        lines.push("| First | Second | Lines |");
        lines.push("| --- | --- | ---: |");
        for (const c of ch.jscpd.topClones) {
          lines.push(
            `| \`${c.firstFile}:${c.firstStartLine}-${c.firstEndLine}\` | \`${c.secondFile}:${c.secondStartLine}-${c.secondEndLine}\` | ${c.lines} |`,
          );
        }
        lines.push("");
      }
      lines.push("</details>");
      lines.push("");
    }
  }

  return lines.join("\n");
}
