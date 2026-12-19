/// <reference types="bun" />
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
  createInstrumentedD1,
  formatMarkdownSummary,
  type ScenarioResult,
  type StressContext,
} from "./harness.ts";
import { runDiscoveryScenarios } from "./scenarios-discovery.ts";
import { runMediaAnalyticsScenarios } from "./scenarios-media-analytics.ts";
import { runSocialScenarios } from "./scenarios-social.ts";
import { createSeededStressDb } from "./seed-dataset.ts";

const TOTAL_BUDGET_MS = 120_000;

function parseSummaryPath(args: readonly string[]): string | null {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg.startsWith("--summary=")) {
      const value = arg.slice("--summary=".length).trim();
      return value ? resolve(process.cwd(), value) : null;
    }
    if (arg === "--summary" && args[i + 1]) {
      return resolve(process.cwd(), args[i + 1]!);
    }
  }
  return null;
}

async function main(): Promise<void> {
  const suiteStart = performance.now();
  const summaryPath = parseSummaryPath(Bun.argv.slice(2));

  console.log(
    "Seeding large-scale SQL stress dataset (20k entries / 200k comments / 100k buckets)...",
  );
  const seeded = createSeededStressDb();

  if (seeded.missingSchemaObjects.length > 0) {
    throw new Error(
      `Missing expected schema objects after migrations: ${seeded.missingSchemaObjects.join(", ")}`,
    );
  }

  console.log(
    `Seeded in ${seeded.seedMs.toFixed(0)} ms | entries=${seeded.counts.entries} comments=${seeded.counts.comments} PV=${seeded.counts.total_pv} visits=${seeded.counts.total_visits} missingBlurhash=${seeded.counts.missing_blurhash}`,
  );

  const instrumented = createInstrumentedD1(seeded.db);
  const ctx: StressContext = {
    db: seeded.db,
    d1: instrumented.d1,
    stats: instrumented.stats,
    resetStats: instrumented.resetStats,
    nowSec: seeded.nowSec,
    nowIso: seeded.nowIso,
  };

  const results: ScenarioResult[] = [];
  results.push(...(await runDiscoveryScenarios(ctx)));
  results.push(...(await runSocialScenarios(ctx)));
  results.push(...(await runMediaAnalyticsScenarios(ctx)));

  seeded.db.close();

  const totalMs = performance.now() - suiteStart;
  const markdown = formatMarkdownSummary({
    seedMs: seeded.seedMs,
    totalMs,
    budgetMs: TOTAL_BUDGET_MS,
    countsSummary: {
      entries: seeded.counts.entries ?? 0,
      translations: seeded.counts.entry_translations ?? 0,
      comments: seeded.counts.comments ?? 0,
      entry_tags: seeded.counts.entry_tags ?? 0,
      pv: seeded.counts.total_pv ?? 0,
      buckets: seeded.counts.analytics_buckets ?? 0,
      visits: seeded.counts.total_visits ?? 0,
      media: seeded.counts.media_assets ?? 0,
    },
    results,
  });

  if (summaryPath) {
    mkdirSync(dirname(summaryPath), { recursive: true });
    writeFileSync(summaryPath, markdown, "utf8");
    console.log(`Summary written to ${summaryPath}`);
  }

  console.log(`\n${markdown}`);

  const failed = results.filter((r) => !r.passed);
  const overBudget = totalMs > TOTAL_BUDGET_MS;
  if (failed.length > 0 || overBudget) {
    if (overBudget) {
      console.error(
        `FAIL: Total suite runtime ${(totalMs / 1000).toFixed(2)}s exceeded budget ${(TOTAL_BUDGET_MS / 1000).toFixed(0)}s`,
      );
    }
    if (failed.length > 0) {
      console.error(`FAIL: ${failed.length} scenario(s) failed guardrails.`);
      for (const f of failed) {
        console.error(`  - ${f.name}: ${f.failures.join("; ")}`);
      }
    }
    process.exit(1);
  }
}

await main();
