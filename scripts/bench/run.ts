/// <reference types="bun" />
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { measureAllBundles } from "./bundle-sizes.ts";
import { measureRuntimePerf } from "./runtime-perf.ts";
import { type BenchReport, toBmfV0, toBmfV1, toMarkdownSummary } from "./types.ts";

type OnlyMode = "all" | "bundle" | "perf";
type OutputFormat = "bmf-v1" | "bmf-v0" | "markdown";

interface CliOptions {
  readonly only: OnlyMode;
  readonly format: OutputFormat;
  readonly out?: string;
  readonly summary?: string;
}

function parseArgs(argv: readonly string[]): CliOptions {
  let only: OnlyMode = "all";
  let format: OutputFormat = "bmf-v1";
  let out: string | undefined;
  let summary: string | undefined;

  for (const arg of argv) {
    if (arg.startsWith("--only=")) {
      const v = arg.slice("--only=".length);
      if (v === "all" || v === "bundle" || v === "perf") only = v;
      else throw new Error(`Invalid --only value: ${v}`);
    } else if (arg.startsWith("--format=")) {
      const v = arg.slice("--format=".length);
      if (v === "bmf-v1" || v === "bmf-v0" || v === "markdown") format = v;
      else throw new Error(`Invalid --format value: ${v}`);
    } else if (arg.startsWith("--out=")) {
      out = arg.slice("--out=".length);
    } else if (arg.startsWith("--summary=")) {
      summary = arg.slice("--summary=".length);
    }
  }
  return { only, format, out, summary };
}

function ensureParentDir(filePath: string): void {
  mkdirSync(dirname(filePath), { recursive: true });
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const rinRoot = resolve(import.meta.dir, "../..");

  const bundles = opts.only === "perf" ? [] : await measureAllBundles(rinRoot);
  const perf = opts.only === "bundle" ? { d1: [], latency: [] } : await measureRuntimePerf(rinRoot);

  const report: BenchReport = {
    generatedAt: new Date().toISOString(),
    bundles,
    d1: perf.d1,
    latency: perf.latency,
  };

  const rendered =
    opts.format === "markdown"
      ? toMarkdownSummary(report)
      : JSON.stringify(opts.format === "bmf-v0" ? toBmfV0(report) : toBmfV1(report), null, 2);

  if (opts.out) {
    const outPath = resolve(rinRoot, opts.out);
    ensureParentDir(outPath);
    writeFileSync(outPath, `${rendered}\n`, "utf8");
  } else {
    console.log(rendered);
  }

  if (opts.summary) {
    const summaryPath = resolve(rinRoot, opts.summary);
    ensureParentDir(summaryPath);
    writeFileSync(summaryPath, `${toMarkdownSummary(report)}\n`, "utf8");
  }
}

await main();
