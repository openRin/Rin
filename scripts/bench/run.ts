/// <reference types="bun" />
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { measureAllBundles } from "./bundle-sizes.ts";
import { measureCodeHealth } from "./code-health.ts";
import { renderPrComment } from "./compare.ts";
import { buildDashboardSite } from "./dashboard.ts";
import { measureFreeTierBudget } from "./free-tier-budget.ts";
import { appendSnapshot, getLatestBaseline, loadHistory, saveHistory } from "./history.ts";
import { measureRuntimePerf } from "./runtime-perf.ts";
import { type BenchReport, type BenchSnapshot, toMarkdownSummary } from "./types.ts";

type OnlyMode = "all" | "bundle" | "perf" | "budget" | "health" | "none";
type OutputFormat = "json" | "markdown";

interface CliOptions {
  readonly only: OnlyMode;
  readonly format: OutputFormat;
  readonly input?: string;
  readonly out?: string;
  readonly summary?: string;
  readonly history?: string;
  readonly updateHistory: boolean;
  readonly sha?: string;
  readonly message?: string;
  readonly ref: string;
  readonly prComment?: string;
  readonly dashboardUrl?: string;
  readonly buildSite?: string;
}

function parseArgs(argv: readonly string[]): CliOptions {
  let only: OnlyMode = "all";
  let format: OutputFormat = "json";
  let input: string | undefined;
  let out: string | undefined;
  let summary: string | undefined;
  let history: string | undefined;
  let updateHistory = false;
  let sha: string | undefined;
  let message: string | undefined;
  let ref = "main";
  let prComment: string | undefined;
  let dashboardUrl: string | undefined;
  let buildSite: string | undefined;

  for (const arg of argv) {
    if (arg.startsWith("--only=")) {
      const v = arg.slice("--only=".length);
      if (
        v === "all" ||
        v === "bundle" ||
        v === "perf" ||
        v === "budget" ||
        v === "health" ||
        v === "none"
      )
        only = v;
      else throw new Error(`Invalid --only value: ${v}`);
    } else if (arg.startsWith("--format=")) {
      const v = arg.slice("--format=".length);
      if (v === "json" || v === "markdown") format = v;
      else throw new Error(`Invalid --format value: ${v}`);
    } else if (arg.startsWith("--input=")) input = arg.slice("--input=".length);
    else if (arg.startsWith("--out=")) out = arg.slice("--out=".length);
    else if (arg.startsWith("--summary=")) summary = arg.slice("--summary=".length);
    else if (arg.startsWith("--history=")) history = arg.slice("--history=".length);
    else if (arg === "--update-history") updateHistory = true;
    else if (arg.startsWith("--sha=")) sha = arg.slice("--sha=".length);
    else if (arg.startsWith("--message=")) message = arg.slice("--message=".length);
    else if (arg.startsWith("--ref=")) ref = arg.slice("--ref=".length);
    else if (arg.startsWith("--pr-comment=")) prComment = arg.slice("--pr-comment=".length);
    else if (arg.startsWith("--dashboard-url="))
      dashboardUrl = arg.slice("--dashboard-url=".length);
    else if (arg.startsWith("--build-site=")) buildSite = arg.slice("--build-site=".length);
  }
  return {
    only,
    format,
    input,
    out,
    summary,
    history,
    updateHistory,
    sha,
    message,
    ref,
    prComment,
    dashboardUrl,
    buildSite,
  };
}

function writeText(filePath: string, content: string): void {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, content, "utf8");
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const rinRoot = resolve(import.meta.dir, "../..");

  let report: BenchReport;
  if (opts.only === "none") {
    if (!opts.input) throw new Error("--only=none requires --input=<report.json>");
    report = JSON.parse(readFileSync(resolve(rinRoot, opts.input), "utf8")) as BenchReport;
  } else {
    const bundles =
      opts.only === "all" || opts.only === "bundle" ? await measureAllBundles(rinRoot) : [];
    const perf =
      opts.only === "all" || opts.only === "perf"
        ? await measureRuntimePerf(rinRoot)
        : { d1: [], latency: [] };
    const budget =
      opts.only === "all" || opts.only === "budget"
        ? await measureFreeTierBudget(rinRoot)
        : undefined;
    const codeHealth =
      opts.only === "all" || opts.only === "health" ? await measureCodeHealth(rinRoot) : undefined;
    report = {
      generatedAt: new Date().toISOString(),
      bundles,
      d1: perf.d1,
      latency: perf.latency,
      ...(budget ? { budget } : {}),
      ...(codeHealth ? { codeHealth } : {}),
    };
  }

  if (opts.out) {
    const rendered =
      opts.format === "markdown" ? toMarkdownSummary(report) : JSON.stringify(report, null, 2);
    writeText(resolve(rinRoot, opts.out), `${rendered}\n`);
  } else if (opts.only !== "none" && !opts.prComment && !opts.buildSite) {
    console.log(
      opts.format === "markdown" ? toMarkdownSummary(report) : JSON.stringify(report, null, 2),
    );
  }

  if (opts.summary) {
    writeText(resolve(rinRoot, opts.summary), `${toMarkdownSummary(report)}\n`);
  }

  const historyPath = opts.history ? resolve(rinRoot, opts.history) : null;
  let history = historyPath ? loadHistory(historyPath) : null;

  if (opts.prComment) {
    const baseline = getLatestBaseline(history);
    const comment = renderPrComment(report, baseline, {
      headSha: opts.sha ?? "HEAD",
      dashboardUrl: opts.dashboardUrl,
    });
    writeText(resolve(rinRoot, opts.prComment), comment);
  }

  if (opts.updateHistory) {
    if (!historyPath) throw new Error("--update-history requires --history=<path>");
    if (!opts.sha) throw new Error("--update-history requires --sha=<sha>");
    const snapshot: BenchSnapshot = {
      sha: opts.sha,
      shortSha: opts.sha.slice(0, 7),
      timestamp: report.generatedAt,
      message: (opts.message ?? "").trim(),
      ref: opts.ref,
      report,
    };
    history = appendSnapshot(history, snapshot);
    saveHistory(historyPath, history);
  }

  if (opts.buildSite) {
    const siteHistory =
      history ??
      appendSnapshot(null, {
        sha: opts.sha ?? "local",
        shortSha: (opts.sha ?? "local").slice(0, 7),
        timestamp: report.generatedAt,
        message: (opts.message ?? "Local snapshot").trim(),
        ref: opts.ref,
        report,
      });
    buildDashboardSite(siteHistory, resolve(rinRoot, opts.buildSite));
  }
}

await main();
