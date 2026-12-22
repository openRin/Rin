import {
  type BenchReport,
  type BenchSnapshot,
  type FreeTierResourceId,
  type FreeTierResourceStatus,
  fmtKiB,
  fmtMs,
  fmtResourceValue,
} from "./types.ts";

export const GZIP_WARN_PCT = 0.05;
export const GZIP_WARN_MIN_BYTES = 512;
export const D1_WARN_DELTA = 1;
export const LATENCY_INFO_PCT = 0.15;
export const BUDGET_WARN_DELTA_PCT = 0.15;
export const BUDGET_WARN_MIN_USAGE_PCT = 2;

export interface BundleComparison {
  readonly name: string;
  readonly category: "core" | "plugin";
  readonly rawBytes: number;
  readonly rawDelta: number | null;
  readonly gzipBytes: number;
  readonly gzipDelta: number | null;
  readonly gzipPct: number | null;
  readonly warn: boolean;
}

export interface D1Comparison {
  readonly name: string;
  readonly roundtrips: number;
  readonly roundtripsDelta: number | null;
  readonly queries: number;
  readonly queriesDelta: number | null;
  readonly warn: boolean;
}

export interface LatencyComparison {
  readonly name: string;
  readonly medianNs: number;
  readonly medianDeltaNs: number | null;
  readonly medianPct: number | null;
  readonly p95Ns: number;
  readonly slowNote: boolean;
}

export interface BudgetComparison {
  readonly id: FreeTierResourceId;
  readonly dailyUsage: number;
  readonly dailyLimit: number;
  readonly unit: "rows" | "bytes" | "requests" | "ms" | "ops";
  readonly usagePct: number;
  readonly status: FreeTierResourceStatus;
  readonly delta: number | null;
  readonly deltaPct: number | null;
  readonly note?: string;
  readonly warn: boolean;
}

export interface BenchComparison {
  readonly bundles: readonly BundleComparison[];
  readonly d1: readonly D1Comparison[];
  readonly latency: readonly LatencyComparison[];
  readonly budget: readonly BudgetComparison[];
  readonly warnings: readonly string[];
}

export function compareReports(
  current: BenchReport,
  baseline: BenchReport | null,
): BenchComparison {
  const baseBundles = new Map((baseline?.bundles ?? []).map((b) => [b.name, b]));
  const baseD1 = new Map((baseline?.d1 ?? []).map((d) => [d.name, d]));
  const baseLatency = new Map((baseline?.latency ?? []).map((l) => [l.name, l]));
  const warnings: string[] = [];

  const bundles: BundleComparison[] = current.bundles.map((b) => {
    const prev = baseBundles.get(b.name);
    const rawDelta = prev ? b.rawBytes - prev.rawBytes : null;
    const gzipDelta = prev ? b.gzipBytes - prev.gzipBytes : null;
    const gzipPct =
      prev && prev.gzipBytes > 0 ? (b.gzipBytes - prev.gzipBytes) / prev.gzipBytes : null;
    const warn =
      gzipDelta !== null &&
      gzipPct !== null &&
      gzipDelta > GZIP_WARN_MIN_BYTES &&
      gzipPct > GZIP_WARN_PCT;
    if (warn && gzipDelta !== null && gzipPct !== null) {
      warnings.push(
        `\`${b.name}\` gzip increased by +${fmtKiB(gzipDelta)} (+${(gzipPct * 100).toFixed(1)}%)`,
      );
    }
    return {
      name: b.name,
      category: b.category,
      rawBytes: b.rawBytes,
      rawDelta,
      gzipBytes: b.gzipBytes,
      gzipDelta,
      gzipPct,
      warn,
    };
  });

  const d1: D1Comparison[] = current.d1.map((d) => {
    const prev = baseD1.get(d.name);
    const roundtripsDelta = prev ? d.roundtrips - prev.roundtrips : null;
    const queriesDelta = prev ? d.queries - prev.queries : null;
    const warn = roundtripsDelta !== null && roundtripsDelta >= D1_WARN_DELTA;
    if (warn && roundtripsDelta !== null) {
      warnings.push(`\`${d.name}\` D1 roundtrips increased by +${roundtripsDelta}`);
    }
    return {
      name: d.name,
      roundtrips: d.roundtrips,
      roundtripsDelta,
      queries: d.queries,
      queriesDelta,
      warn,
    };
  });

  const latency: LatencyComparison[] = current.latency.map((l) => {
    const prev = baseLatency.get(l.name);
    const medianDeltaNs = prev ? l.stats.median - prev.stats.median : null;
    const medianPct =
      prev && prev.stats.median > 0
        ? (l.stats.median - prev.stats.median) / prev.stats.median
        : null;
    const slowNote =
      medianPct !== null &&
      medianDeltaNs !== null &&
      medianPct > LATENCY_INFO_PCT &&
      medianDeltaNs > 50_000;
    return {
      name: l.name,
      medianNs: l.stats.median,
      medianDeltaNs,
      medianPct,
      p95Ns: l.stats.p95,
      slowNote,
    };
  });

  const baseBudget = new Map((baseline?.budget?.resources ?? []).map((r) => [r.id, r]));
  const budget: BudgetComparison[] = (current.budget?.resources ?? []).map((r) => {
    const prev = baseBudget.get(r.id);
    const delta = prev ? r.dailyUsage - prev.dailyUsage : null;
    const deltaPct =
      prev && prev.dailyUsage > 0 ? (r.dailyUsage - prev.dailyUsage) / prev.dailyUsage : null;
    const regressed =
      deltaPct !== null &&
      deltaPct > BUDGET_WARN_DELTA_PCT &&
      r.usagePct >= BUDGET_WARN_MIN_USAGE_PCT;
    const warn = r.status !== "ok" || regressed;
    if (r.status !== "ok") {
      warnings.push(`\`${r.id}\` Free-Tier usage is ${r.usagePct.toFixed(1)}% (${r.status})`);
    } else if (regressed && deltaPct !== null) {
      warnings.push(
        `\`${r.id}\` daily usage increased by +${(deltaPct * 100).toFixed(1)}% (${r.usagePct.toFixed(2)}% of limit)`,
      );
    }
    return {
      id: r.id,
      dailyUsage: r.dailyUsage,
      dailyLimit: r.dailyLimit,
      unit: r.unit,
      usagePct: r.usagePct,
      status: r.status,
      delta,
      deltaPct,
      ...(r.note ? { note: r.note } : {}),
      warn,
    };
  });

  return { bundles, d1, latency, budget, warnings };
}

function fmtSignedBytes(delta: number | null, pct: number | null): string {
  if (delta === null) return "new";
  if (delta === 0) return "±0";
  const sign = delta > 0 ? "+" : "-";
  const pctStr = pct !== null ? ` (${sign}${Math.abs(pct * 100).toFixed(1)}%)` : "";
  return `${sign}${fmtKiB(Math.abs(delta))}${pctStr}`;
}

function fmtSignedInt(delta: number | null): string {
  if (delta === null) return "new";
  if (delta === 0) return "±0";
  return delta > 0 ? `+${delta}` : `${delta}`;
}

function fmtSignedMs(deltaNs: number | null, pct: number | null): string {
  if (deltaNs === null) return "new";
  if (Math.abs(deltaNs) < 10_000) return "±0";
  const sign = deltaNs > 0 ? "+" : "-";
  const pctStr = pct !== null ? ` (${sign}${Math.abs(pct * 100).toFixed(1)}%)` : "";
  return `${sign}${fmtMs(Math.abs(deltaNs))}${pctStr}`;
}

export function renderPrComment(
  current: BenchReport,
  baseline: BenchSnapshot | null,
  opts: { headSha: string; dashboardUrl?: string },
): string {
  const cmp = compareReports(current, baseline?.report ?? null);
  const headShort = opts.headSha.slice(0, 7);
  const lines: string[] = [];

  lines.push("<!-- rin-benchmark-report -->");
  if (cmp.warnings.length > 0) {
    lines.push(`### ⚠️ Benchmark Report — ${cmp.warnings.length} regression warning(s)`);
  } else {
    lines.push("### ✅ Benchmark Report — No regressions detected");
  }
  lines.push("");

  const metaParts = [
    baseline
      ? `Comparing \`${headShort}\` against \`main\` (\`${baseline.shortSha}\`)`
      : `First baseline snapshot for \`${headShort}\` (no prior \`main\` data yet)`,
  ];
  if (opts.dashboardUrl) {
    metaParts.push(`[View History Dashboard](${opts.dashboardUrl})`);
  }
  lines.push(metaParts.join(" · "));
  lines.push("");

  if (cmp.warnings.length > 0) {
    for (const w of cmp.warnings) lines.push(`- ⚠️ ${w}`);
    lines.push("");
  }

  const coreBundles = cmp.bundles.filter((b) => b.category === "core");
  const pluginBundles = cmp.bundles.filter((b) => b.category === "plugin");
  const changedPlugins = pluginBundles.filter(
    (b) => b.warn || (b.gzipDelta !== null && Math.abs(b.gzipDelta) >= 256),
  );

  lines.push("#### Core Bundles");
  lines.push("| Bundle | Raw | Gzip | Gzip Δ |");
  lines.push("| --- | ---: | ---: | ---: |");
  for (const b of coreBundles) {
    const flag = b.warn ? " ⚠️" : "";
    lines.push(
      `| \`${b.name}\` | ${fmtKiB(b.rawBytes)} | ${fmtKiB(b.gzipBytes)} | ${fmtSignedBytes(b.gzipDelta, b.gzipPct)}${flag} |`,
    );
  }
  lines.push("");

  lines.push("#### D1 Roundtrips (Deterministic)");
  lines.push("| Route | Roundtrips | Δ | SQL Queries | Δ |");
  lines.push("| --- | ---: | ---: | ---: | ---: |");
  for (const d of cmp.d1) {
    const flag = d.warn ? " ⚠️" : "";
    lines.push(
      `| \`${d.name}\` | ${d.roundtrips} | ${fmtSignedInt(d.roundtripsDelta)}${flag} | ${d.queries} | ${fmtSignedInt(d.queriesDelta)} |`,
    );
  }
  lines.push("");

  lines.push("#### Runtime Latency (Informational)");
  lines.push("| Benchmark | Median | Δ | p95 |");
  lines.push("| --- | ---: | ---: | ---: |");
  for (const l of cmp.latency) {
    const flag = l.slowNote ? " ⚡" : "";
    lines.push(
      `| \`${l.name}\` | ${fmtMs(l.medianNs)} | ${fmtSignedMs(l.medianDeltaNs, l.medianPct)}${flag} | ${fmtMs(l.p95Ns)} |`,
    );
  }
  lines.push("");

  if (cmp.budget.length > 0) {
    lines.push("#### Cloudflare Free-Tier Daily Budget");
    lines.push("| Resource | Daily Usage | Limit | Usage % | Δ | Status |");
    lines.push("| --- | ---: | ---: | ---: | ---: | --- |");
    for (const r of cmp.budget) {
      const statusIcon =
        r.status === "critical" ? "🔴 critical" : r.status === "warn" ? "🟡 warn" : "🟢 ok";
      const deltaStr =
        r.delta === null
          ? "new"
          : Math.abs(r.delta) < 0.01
            ? "±0"
            : `${r.delta > 0 ? "+" : "-"}${fmtResourceValue(Math.abs(r.delta), r.unit)}${r.deltaPct !== null ? ` (${r.delta > 0 ? "+" : "-"}${Math.abs(r.deltaPct * 100).toFixed(1)}%)` : ""}`;
      const flag = r.warn && r.status === "ok" ? " ⚠️" : "";
      lines.push(
        `| \`${r.id}\` | ${fmtResourceValue(r.dailyUsage, r.unit)} | ${fmtResourceValue(r.dailyLimit, r.unit)} | ${r.usagePct.toFixed(2)}% | ${deltaStr}${flag} | ${statusIcon} |`,
      );
    }
    lines.push("");
  }

  if (changedPlugins.length > 0) {
    lines.push("#### Changed Built-in Plugins (≥ 256 B gzip)");
    lines.push("| Plugin | Raw | Gzip | Gzip Δ |");
    lines.push("| --- | ---: | ---: | ---: |");
    for (const b of changedPlugins) {
      const flag = b.warn ? " ⚠️" : "";
      lines.push(
        `| \`${b.name}\` | ${fmtKiB(b.rawBytes)} | ${fmtKiB(b.gzipBytes)} | ${fmtSignedBytes(b.gzipDelta, b.gzipPct)}${flag} |`,
      );
    }
    lines.push("");
  }

  lines.push(`<details><summary>All ${pluginBundles.length} Built-in Plugins</summary>`);
  lines.push("");
  lines.push("| Plugin | Raw | Gzip | Gzip Δ |");
  lines.push("| --- | ---: | ---: | ---: |");
  for (const b of pluginBundles) {
    const flag = b.warn ? " ⚠️" : "";
    lines.push(
      `| \`${b.name}\` | ${fmtKiB(b.rawBytes)} | ${fmtKiB(b.gzipBytes)} | ${fmtSignedBytes(b.gzipDelta, b.gzipPct)}${flag} |`,
    );
  }
  lines.push("");
  lines.push("</details>");
  lines.push("");

  return lines.join("\n");
}
