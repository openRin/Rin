import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BUNDLED_MIGRATIONS } from "@openrin/db/migrations";
import { BUNDLED_PLUGIN_MIGRATIONS } from "../../.rin/generated/plugin-migrations.ts";
import {
  collectCoreClientFiles,
  parseAdminEntryAssets,
  partitionClientAssets,
} from "./bundle-sizes.ts";
import {
  classifySourcePath,
  computeCrossPluginPatterns,
  computeHotspots,
  computeSubsystems,
  countBranches,
  measureCodeHealth,
  parseJscpdJson,
  parseKnipJson,
} from "./code-health.ts";
import { compareReports, renderPrComment } from "./compare.ts";
import { buildDashboardSite } from "./dashboard.ts";
import { DASHBOARD_I18N, DASHBOARD_LOCALES } from "./dashboard-i18n.ts";
import { DASHBOARD_METRICS_I18N } from "./dashboard-metrics-i18n.ts";
import { classifyDelta, computeYAxisRange } from "./dashboard-scale.ts";
import { computeTableWriteMultipliers, measureFreeTierBudget } from "./free-tier-budget.ts";
import { appendSnapshot, getLatestBaseline } from "./history.ts";
import {
  type BenchReport,
  type BenchSnapshot,
  type CodeHealthReport,
  computeLatencyStats,
  type FreeTierBudgetReport,
  toMarkdownSummary,
} from "./types.ts";

function makeReport(overrides?: Partial<BenchReport>): BenchReport {
  return {
    generatedAt: "2026-12-19T00:00:00.000Z",
    bundles: [
      {
        name: "bundle/worker/entry",
        category: "core",
        rawBytes: 20480,
        gzipBytes: 10240,
        files: 1,
      },
      { name: "plugin/tags", category: "plugin", rawBytes: 4096, gzipBytes: 2048, files: 2 },
    ],
    d1: [{ name: "perf/d1/api-site", roundtrips: 1, queries: 1 }],
    latency: [
      {
        name: "perf/api/site",
        stats: computeLatencyStats([1_000_000, 2_000_000, 3_000_000]),
      },
    ],
    ...overrides,
  };
}

describe("bench helpers", () => {
  test("computeLatencyStats sorts samples and computes median, mean, and percentiles", () => {
    const stats = computeLatencyStats([500, 100, 300, 200, 400]);
    expect(stats.median).toBe(300);
    expect(stats.mean).toBe(300);
    expect(stats.p25).toBe(200);
    expect(stats.p75).toBe(400);
    expect(stats.p95).toBe(480);
    expect(stats.min).toBe(100);
    expect(stats.max).toBe(500);
    expect(stats.samples).toBe(5);
  });

  test("collectCoreClientFiles walks static imports and ignores dynamicImports", () => {
    const manifest = {
      "generated/enhancer.ts": {
        file: "assets/enhancer.js",
        isEntry: true,
        imports: ["_shared.js"],
        dynamicImports: ["_shiki.js", "_mermaid.js"],
        css: ["assets/enhancer.css"],
      },
      "_shared.js": { file: "assets/shared.js" },
      "_shiki.js": { file: "assets/shiki.js" },
      "_mermaid.js": { file: "assets/mermaid.js" },
    };
    expect(collectCoreClientFiles(manifest, ["generated/enhancer.ts"], "js")).toEqual([
      "assets/enhancer.js",
      "assets/shared.js",
    ]);
    expect(collectCoreClientFiles(manifest, ["generated/enhancer.ts"], "css")).toEqual([
      "assets/enhancer.css",
    ]);
  });

  test("partitionClientAssets splits app and lazy-vendor subgraphs disjointly and exhaustively", () => {
    const manifest = {
      "generated/enhancer.ts": {
        file: "assets/enhancer-aaa.js",
        isEntry: true,
        imports: ["_shared-core.js"],
        dynamicImports: ["../node_modules/@openrin/web-host/client/prose-mermaid.js"],
        css: ["assets/enhancer-aaa.css"],
      },
      "generated/styles/theme-classic.less": {
        file: "assets/theme-classic-aaa.css",
        isEntry: true,
      },
      "_shared-core.js": {
        file: "assets/shared-core.js",
        css: ["assets/shared-core.css"],
        dynamicImports: ["../plugins/comments/src/island.ts"],
      },
      "../plugins/comments/src/island.ts": {
        file: "assets/comments-island.js",
      },
      "../node_modules/@openrin/web-host/client/prose-mermaid.js": {
        file: "assets/prose-mermaid-aaa.js",
        imports: ["_shared-core.js", "_chunk-mermaid-core.js"],
        dynamicImports: ["_cytoscape.js"],
        css: ["assets/prose-mermaid.css"],
      },
      "_chunk-mermaid-core.js": {
        file: "assets/chunk-mermaid-core.js",
      },
      "_cytoscape.js": {
        file: "assets/cytoscape.js",
      },
      "../node_modules/@shikijs/langs/dist/typescript.mjs": {
        file: "assets/typescript.js",
        imports: ["_shiki-shared.js"],
      },
      "_shiki-shared.js": {
        file: "assets/shiki-shared.js",
      },
      "../node_modules/@openrin/web-host/client/prose-katex-css.js": {
        file: "assets/prose-katex-css.css",
      },
    };

    const assetFiles = [
      "enhancer-aaa.js",
      "enhancer-aaa.css",
      "theme-classic-aaa.css",
      "shared-core.js",
      "shared-core.css",
      "comments-island.js",
      "prose-mermaid-aaa.js",
      "prose-mermaid.css",
      "chunk-mermaid-core.js",
      "cytoscape.js",
      "typescript.js",
      "shiki-shared.js",
      "prose-katex-css.css",
    ];

    const result = partitionClientAssets(manifest, assetFiles);
    expect(result.appFiles).toEqual([
      "comments-island.js",
      "enhancer-aaa.css",
      "enhancer-aaa.js",
      "shared-core.css",
      "shared-core.js",
      "theme-classic-aaa.css",
    ]);
    expect(result.lazyVendorFiles).toEqual([
      "chunk-mermaid-core.js",
      "cytoscape.js",
      "prose-katex-css.css",
      "prose-mermaid-aaa.js",
      "prose-mermaid.css",
      "shiki-shared.js",
      "typescript.js",
    ]);

    const appSet = new Set(result.appFiles);
    const overlap = result.lazyVendorFiles.filter((f) => appSet.has(f));
    expect(overlap).toEqual([]);
    expect(result.appFiles.length + result.lazyVendorFiles.length).toBe(assetFiles.length);

    // Also supports full "assets/..." paths without stripping them from the returned lists.
    const prefixed = partitionClientAssets(
      manifest,
      assetFiles.map((f) => `assets/${f}`),
    );
    expect(prefixed.appFiles).toEqual(result.appFiles.map((f) => `assets/${f}`));
    expect(prefixed.lazyVendorFiles).toEqual(result.lazyVendorFiles.map((f) => `assets/${f}`));
  });

  test("parseAdminEntryAssets extracts script and stylesheet assets from admin index.html", () => {
    const html = `
      <script type="module" src="/admin/assets/admin-index-abc.js"></script>
      <link rel="stylesheet" href="/admin/assets/admin-index-xyz.css">
      <link rel="icon" href="data:,">
    `;
    expect(parseAdminEntryAssets(html)).toEqual([
      "assets/admin-index-abc.js",
      "assets/admin-index-xyz.css",
    ]);
  });

  test("formats Markdown summary cleanly", () => {
    const md = toMarkdownSummary(makeReport());
    expect(md).toContain("bundle/worker/entry");
    expect(md).toContain("plugin/tags");
    expect(md).toContain("perf/d1/api-site");
    expect(md).toContain("perf/api/site");
    expect(md).toContain("10.00 KiB");
  });

  test("appendSnapshot deduplicates by sha and caps maxEntries", () => {
    const s1: BenchSnapshot = {
      sha: "aaa1111",
      shortSha: "aaa1111",
      timestamp: "2026-12-17T00:00:00.000Z",
      message: "first",
      ref: "main",
      report: makeReport(),
    };
    const s2: BenchSnapshot = {
      ...s1,
      sha: "bbb2222",
      shortSha: "bbb2222",
      timestamp: "2026-12-18T00:00:00.000Z",
    };
    const s3: BenchSnapshot = {
      ...s1,
      sha: "ccc3333",
      shortSha: "ccc3333",
      timestamp: "2026-12-19T00:00:00.000Z",
    };
    let h = appendSnapshot(null, s1, "openRin/Rin", 2);
    h = appendSnapshot(h, { ...s1, message: "updated" }, "openRin/Rin", 2);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]?.message).toBe("updated");
    h = appendSnapshot(h, s2, "openRin/Rin", 2);
    h = appendSnapshot(h, s3, "openRin/Rin", 2);
    expect(h.entries.map((e) => e.sha)).toEqual(["bbb2222", "ccc3333"]);
    expect(getLatestBaseline(h)?.sha).toBe("ccc3333");
  });

  test("compareReports & renderPrComment flag gzip >5%/>512B and D1 +1 regressions without noisy false positives", () => {
    const base = makeReport();
    const curr = makeReport({
      bundles: [
        {
          name: "bundle/worker/entry",
          category: "core",
          rawBytes: 22480,
          gzipBytes: 11264,
          files: 1,
        },
        { name: "plugin/tags", category: "plugin", rawBytes: 4200, gzipBytes: 2300, files: 2 },
      ],
      d1: [{ name: "perf/d1/api-site", roundtrips: 2, queries: 2 }],
    });
    const cmp = compareReports(curr, base);
    expect(cmp.warnings).toHaveLength(2);
    expect(cmp.bundles.find((b) => b.name === "bundle/worker/entry")?.warn).toBe(true);
    expect(cmp.bundles.find((b) => b.name === "plugin/tags")?.warn).toBe(false);
    expect(cmp.d1[0]?.warn).toBe(true);

    const comment = renderPrComment(
      curr,
      {
        sha: "1234567abcdef",
        shortSha: "1234567",
        timestamp: "2026-12-18T00:00:00.000Z",
        message: "base",
        ref: "main",
        report: base,
      },
      { headSha: "deadbeef12345", dashboardUrl: "https://openrin.github.io/Rin/" },
    );
    expect(comment).toContain("<!-- rin-benchmark-report -->");
    expect(comment).toContain("2 regression warning(s)");
    expect(comment).toContain("11.00 KiB");
    expect(comment).toContain("+1.00 KiB (+10.0%)");
    expect(comment).toContain("https://openrin.github.io/Rin/");
    expect(comment).toContain("<details><summary>All 1 Built-in Plugins</summary>");
  });

  test("buildDashboardSite outputs clean static assets without left borders or innerHTML", () => {
    const dir = mkdtempSync(join(tmpdir(), "rin-bench-site-"));
    try {
      const history = appendSnapshot(null, {
        sha: "abc1234567",
        shortSha: "abc1234",
        timestamp: "2026-12-19T00:00:00.000Z",
        message: "test snapshot",
        ref: "main",
        report: makeReport(),
      });
      buildDashboardSite(history, dir);
      for (const rel of [
        ".nojekyll",
        "index.html",
        "styles.css",
        "app.js",
        "rin-icon.png",
        "data/history.json",
      ]) {
        expect(existsSync(join(dir, rel))).toBe(true);
      }
      const html = readFileSync(join(dir, "index.html"), "utf8");
      const css = readFileSync(join(dir, "styles.css"), "utf8");
      const js = readFileSync(join(dir, "app.js"), "utf8");
      expect(html).toContain("classic-header-glow");
      expect(html).toContain("classic-mode-switch");
      expect(html).toContain("./rin-icon.png");
      expect(html).not.toContain("classic-brand-dot");
      expect(html).toContain("locale-menu");
      expect(html).toContain('data-locale="zh-CN"');
      expect(html).toContain('data-locale="zh-TW"');
      expect(html).toContain('data-locale="ja"');
      expect(css).toContain("#fc466b");
      expect(css).not.toMatch(/border-left|border-inline-start/);
      expect(css).not.toContain("justify-self: stretch");
      expect(js).not.toContain("innerHTML");
      expect(js).toContain("const I18N = ");
      expect(js).toContain("const METRICS_I18N = ");
      expect(js).toContain("const SCALE_CFG = ");
      expect(js).toContain("基准测试");
      expect(js).toContain("ベンチマーク");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("DASHBOARD_I18N and DASHBOARD_METRICS_I18N maintain exact key parity across all 4 locales", () => {
    const collectKeys = (obj: Record<string, unknown>, prefix = ""): string[] =>
      Object.entries(obj)
        .flatMap(([k, v]) => {
          const path = prefix ? `${prefix}.${k}` : k;
          return v && typeof v === "object"
            ? collectKeys(v as Record<string, unknown>, path)
            : [path];
        })
        .sort();

    expect(DASHBOARD_LOCALES).toEqual(["en", "zh-CN", "zh-TW", "ja"]);
    const baseKeys = collectKeys(DASHBOARD_I18N.en as unknown as Record<string, unknown>);
    for (const loc of DASHBOARD_LOCALES) {
      expect(collectKeys(DASHBOARD_I18N[loc] as unknown as Record<string, unknown>)).toEqual(
        baseKeys,
      );
    }
    expect(DASHBOARD_I18N["zh-CN"].localeShort).toBe("简中");
    for (const metricId of ["bundle/client/app", "bundle/client/lazy-vendors"]) {
      expect(DASHBOARD_METRICS_I18N[metricId]).toBeDefined();
    }
    for (const [metricId, locales] of Object.entries(DASHBOARD_METRICS_I18N)) {
      for (const loc of DASHBOARD_LOCALES) {
        expect(locales[loc]?.trim().length, `${metricId}:${loc}`).toBeGreaterThan(0);
      }
    }
  });

  test("computeYAxisRange prevents exaggerating tiny bundle wiggles while supporting zero-base and D1 integers", () => {
    const kb = (n: number) => n * 1024;
    const tiny = computeYAxisRange([kb(384), kb(385.4)], "bundle", "smart");
    expect(tiny.truncated).toBe(true);
    expect(tiny.max - tiny.min).toBeGreaterThanOrEqual(kb(385.4) * 0.2);
    expect(tiny.ticks).toHaveLength(5);

    const bigDrop = computeYAxisRange([kb(21.7), kb(238.9)], "bundle", "smart");
    expect(bigDrop.min).toBe(0);
    expect(bigDrop.truncated).toBe(false);

    const zeroMode = computeYAxisRange([kb(384), kb(385.4)], "bundle", "zero");
    expect(zeroMode.min).toBe(0);
    expect(zeroMode.truncated).toBe(false);
    expect(zeroMode.max).toBeGreaterThanOrEqual(kb(385.4));

    const d1 = computeYAxisRange([1, 2], "d1", "smart");
    expect(d1.min).toBe(0);
    expect(d1.step).toBe(1);
    expect(d1.ticks).toEqual([0, 1, 2, 3, 4]);
    expect(d1.truncated).toBe(false);
  });

  test("classifyDelta filters sub-threshold bundle and latency noise while keeping real changes", () => {
    expect(classifyDelta(300_000, null, "bundle").status).toBe("baseline");
    expect(classifyDelta(300_050, 300_000, "bundle").status).toBe("unchanged");
    expect(classifyDelta(300_400, 300_000, "bundle").status).toBe("unchanged");
    expect(classifyDelta(301_500, 300_000, "bundle").status).toBe("up");
    expect(classifyDelta(298_000, 300_000, "bundle").status).toBe("down");

    expect(classifyDelta(1_020_000, 1_000_000, "latency").status).toBe("unchanged");
    expect(classifyDelta(1_040_000, 1_000_000, "latency").status).toBe("unchanged");
    expect(classifyDelta(1_200_000, 1_000_000, "latency").status).toBe("up");
    expect(classifyDelta(800_000, 1_000_000, "latency").status).toBe("down");

    expect(classifyDelta(1, 1, "d1").status).toBe("unchanged");
    expect(classifyDelta(2, 1, "d1").status).toBe("up");
    expect(classifyDelta(1, 2, "d1").status).toBe("down");
  });

  test("computeTableWriteMultipliers accounts for SQLite indexes including trimmed analytics indexes", () => {
    const sqlite = new Database(":memory:");
    try {
      for (const m of [...BUNDLED_MIGRATIONS, ...BUNDLED_PLUGIN_MIGRATIONS]) sqlite.exec(m.sql);
      const mult = computeTableWriteMultipliers(sqlite);
      expect(mult.page_input_deps).toBe(3);
      expect([4, 5]).toContain(mult.background_jobs);
      expect(mult.entry_stats).toBe(1);
      expect(mult.analytics_events).toBe(1);
      expect(mult.entries).toBeGreaterThanOrEqual(2);
    } finally {
      sqlite.close();
    }
  });

  test("compareReports, renderPrComment, and buildDashboardSite handle budget reports and legacy snapshots", () => {
    const makeBudget = (
      d1Writes: number,
      status: "ok" | "warn" | "critical",
    ): FreeTierBudgetReport => ({
      workload: {
        publishedPosts: 30,
        locales: 2,
        pages: 4,
        tags: 20,
        comments: 40,
        moments: 10,
        friends: 8,
        mediaAssets: 25,
        mediaAssetAvgBytes: 153_600,
        edgeHitsPerDay: 1_520,
        edgeMissesPerDay: 380,
        visitsPerDay: 2_000,
      },
      resources: [
        {
          id: "d1_rows_written",
          dailyUsage: d1Writes,
          dailyLimit: 100_000,
          unit: "rows",
          usagePct: (d1Writes / 100_000) * 100,
          status,
        },
        {
          id: "r2_storage_bytes",
          dailyUsage: 4 * 1024 * 1024,
          dailyLimit: 10 * 1024 * 1024 * 1024,
          unit: "bytes",
          usagePct: 0.04,
          status: "ok",
        },
      ],
      scenarios: [],
      d1TableMultipliers: { page_input_deps: 3 },
    });

    // Legacy snapshot without budget remains clean
    const legacyCmp = compareReports(makeReport(), makeReport());
    expect(legacyCmp.budget).toHaveLength(0);
    expect(legacyCmp.warnings).toHaveLength(0);

    // Budget regression >15% when usage >=2% triggers warning
    const base = makeReport({ budget: makeBudget(5_000, "ok") });
    const regressed = makeReport({ budget: makeBudget(6_500, "ok") });
    const regCmp = compareReports(regressed, base);
    expect(regCmp.budget.find((r) => r.id === "d1_rows_written")?.warn).toBe(true);
    expect(regCmp.warnings.some((w) => w.includes("d1_rows_written"))).toBe(true);

    // High usage status !== ok triggers warning even without baseline
    const warnOnly = compareReports(makeReport({ budget: makeBudget(55_000, "warn") }), null);
    expect(warnOnly.warnings.some((w) => w.includes("warn"))).toBe(true);

    const comment = renderPrComment(
      regressed,
      {
        sha: "1234567abcdef",
        shortSha: "1234567",
        timestamp: "2026-12-21T00:00:00.000Z",
        message: "base",
        ref: "main",
        report: base,
      },
      { headSha: "deadbeef12345" },
    );
    expect(comment).toContain("#### Cloudflare Free-Tier Daily Budget");
    expect(comment).toContain("d1_rows_written");

    const dir = mkdtempSync(join(tmpdir(), "rin-bench-budget-site-"));
    try {
      const history = appendSnapshot(null, {
        sha: "abc1234567",
        shortSha: "abc1234",
        timestamp: "2026-12-22T00:00:00.000Z",
        message: "budget snapshot",
        ref: "main",
        report: regressed,
      });
      buildDashboardSite(history, dir);
      const html = readFileSync(join(dir, "index.html"), "utf8");
      const css = readFileSync(join(dir, "styles.css"), "utf8");
      const js = readFileSync(join(dir, "app.js"), "utf8");
      expect(html).toContain('data-tab="budget"');
      expect(css).not.toMatch(/border-left|border-inline-start/);
      expect(js).not.toContain("innerHTML");
      expect(js).toContain("budget/d1_rows_written");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("measureFreeTierBudget returns all 9 Cloudflare Free-Tier resources", async () => {
    const rinRoot = join(import.meta.dir, "../..");
    const report = await measureFreeTierBudget(rinRoot);
    const ids = report.resources.map((r) => r.id).sort();
    expect(ids).toEqual([
      "d1_rows_read",
      "d1_rows_written",
      "d1_storage_bytes",
      "queue_ops",
      "r2_class_a_ops",
      "r2_class_b_ops",
      "r2_storage_bytes",
      "worker_cpu_p95_ms",
      "worker_requests",
    ]);
    for (const r of report.resources) {
      expect(Number.isFinite(r.dailyUsage)).toBe(true);
      expect(r.dailyUsage).toBeGreaterThanOrEqual(0);
      expect(r.dailyLimit).toBeGreaterThan(0);
      expect(Number.isFinite(r.usagePct)).toBe(true);
      // Wall-clock CPU latency varies by runner hardware (e.g., SSR on shared CI vCPUs);
      // assert deterministic quota metrics strictly stay "ok".
      if (r.id !== "worker_cpu_p95_ms") {
        expect(r.status).toBe("ok");
      }
    }
    expect(report.scenarios.length).toBe(10);
    const byId = new Map(report.scenarios.map((s) => [s.id, s]));
    expect(byId.has("entry_body_edit_burst_sync")).toBe(true);
    expect(byId.has("entry_publish_full_sync")).toBe(true);
    expect(byId.has("internal_noise_writes")).toBe(true);
    // Guard sdk#91: internal plugin_tables / plugin_kv / analytics_events writes must never trigger mirror rebuilds
    expect(byId.get("internal_noise_writes")?.r2ClassAPerOp).toBe(0);
    expect(byId.get("internal_noise_writes")?.queueOpsPerOp).toBe(0);
    // Guard HTTP vs async queue CPU separation while preserving end-to-end quota accounting.
    const guestComment = byId.get("guest_comment_create");
    expect(guestComment?.queueOpsPerOp ?? 0).toBeGreaterThan(0);
    expect(guestComment?.r2ClassAPerOp ?? 0).toBeGreaterThan(0);
    expect(guestComment?.queueCpuP95Ms ?? -1).toBeGreaterThan(0);
    expect(Number.isFinite(guestComment?.queueCpuP95Ms)).toBe(true);
    const visitBeacon = byId.get("analytics_visit_beacon");
    expect(visitBeacon?.queueCpuP95Ms ?? -1).toBeGreaterThanOrEqual(0);
    expect(Number.isFinite(visitBeacon?.queueCpuP95Ms)).toBe(true);
    // Guard steady-state diffing & background_jobs throttling: deploy refresh with unchanged hashes
    // only updates background_jobs at milestone chunks (mult=4), whereas a regressed full
    // page_input_deps rewrite (~1,339 rows * 2 * 3x ≈ 8,034) exceeds this cap by >100x.
    expect(byId.get("deploy_refresh_steady")?.d1RowsWrittenPerOp ?? 999).toBeLessThan(60);
    // Guard rapid body-only burst edits: must coalesce to targeted deps sync, never mirror:full.
    expect(byId.get("entry_body_edit_burst_sync")?.r2ClassAPerOp ?? 999).toBeLessThan(15);
    expect(byId.get("entry_body_edit_burst_sync")?.d1RowsWrittenPerOp ?? 999).toBeLessThan(300);
    // Guard R2 page_input_deps & analytics spool offload: full sync and daily D1 writes stay low.
    expect(byId.get("entry_publish_full_sync")?.d1RowsWrittenPerOp ?? 999).toBeLessThan(150);
    const d1Written = report.resources.find((r) => r.id === "d1_rows_written");
    expect(d1Written?.dailyUsage ?? Number.POSITIVE_INFINITY).toBeLessThan(4_000);
  });

  test("code-health helpers classify paths, count branches, rank hotspots, and parse knip/jscpd JSON", () => {
    expect(classifySourcePath("plugins/r2-mirror/src/mirror/plan.ts")).toBe("src");
    expect(classifySourcePath("plugins/r2-mirror/src/__tests__/plan.test.ts")).toBe("test");
    expect(classifySourcePath("tests/ssr/ssr.test.ts")).toBe("test");
    expect(classifySourcePath("migrations/0001_init.sql")).toBe("ignore");
    expect(classifySourcePath("packages/blog-core/src/index.d.ts")).toBe("ignore");

    const br = countBranches("// if (ignored)\nif (a && b) {\n  return c ? d : e;\n}\n");
    expect(br).toBe(3);

    const hotspots = computeHotspots(
      [
        { file: "plugins/a.ts", loc: 500, branches: 50 },
        { file: "plugins/b.ts", loc: 80, branches: 20 },
        { file: "scripts/bench/dashboard-client.ts", loc: 700, branches: 80 },
        { file: "plugins/c.ts", loc: 300, branches: 90 },
      ],
      new Map([
        ["plugins/a.ts", 10],
        ["plugins/b.ts", 99],
        ["scripts/bench/dashboard-client.ts", 50],
        ["plugins/c.ts", 20],
      ]),
    );
    expect(hotspots.map((h) => h.file)).toEqual(["plugins/c.ts", "plugins/a.ts"]);

    const knip = parseKnipJson(
      JSON.stringify({
        issues: [
          {
            file: "scripts/old.ts",
            files: [{ name: "scripts/old.ts" }],
            exports: [{ name: "foo" }, { name: "bar" }],
            types: [{ name: "Baz" }],
            dependencies: [{ name: "pkg-a" }],
            devDependencies: [],
            unlisted: [{ name: "pkg-b" }],
            duplicates: [],
          },
        ],
      }),
    );
    expect(knip.available).toBe(true);
    expect(knip.unusedFiles).toBe(1);
    expect(knip.unusedExports).toBe(2);
    expect(knip.unusedTypes).toBe(1);
    expect(knip.unusedDeps).toBe(1);
    expect(knip.unlistedDeps).toBe(1);
    expect(knip.totalIssues).toBe(6);
    expect(knip.topFiles[0]).toEqual({
      file: "scripts/old.ts",
      issues: 6,
      kinds: ["files", "exports", "types", "deps", "unlisted"],
    });

    const jscpd = parseJscpdJson(
      JSON.stringify({
        statistics: {
          total: { clones: 2, duplicatedLines: 30, lines: 1000, percentage: 3.016 },
        },
        duplicates: [
          {
            lines: 10,
            firstFile: { name: "/repo/a.ts", startLoc: { line: 1 }, endLoc: { line: 10 } },
            secondFile: { name: "/repo/b.ts", startLoc: { line: 5 }, endLoc: { line: 14 } },
          },
          {
            lines: 20,
            firstFile: { name: "/repo/c.ts", startLoc: { line: 2 }, endLoc: { line: 21 } },
            secondFile: { name: "/repo/d.ts", startLoc: { line: 9 }, endLoc: { line: 28 } },
          },
        ],
      }),
      "/repo",
    );
    expect(jscpd.available).toBe(true);
    expect(jscpd.percentage).toBe(3.02);
    expect(jscpd.topClones.map((c) => c.firstFile)).toEqual(["c.ts", "a.ts"]);
    expect(jscpd.topClones[0]?.lines).toBe(20);
  });

  test("computeSubsystems ranks high-entropy L2 targets and filters small groups", () => {
    const files = [
      // Qualifies: 3 files, 450 LOC, 1 tiny (<80L), churn 7
      { file: "plugins/alpha/src/mirror/a.ts", loc: 200, branches: 40 },
      { file: "plugins/alpha/src/mirror/b.ts", loc: 200, branches: 20 },
      { file: "plugins/alpha/src/mirror/tiny.ts", loc: 50, branches: 5 },
      // Qualifies: directly under src/ (no subdir), 3 files, 420 LOC, 0 tiny
      { file: "packages/core/src/a.ts", loc: 140, branches: 10 },
      { file: "packages/core/src/b.ts", loc: 140, branches: 10 },
      { file: "packages/core/src/c.ts", loc: 140, branches: 10 },
      // Filtered out: only 2 files
      { file: "plugins/beta/src/small/a.ts", loc: 300, branches: 10 },
      { file: "plugins/beta/src/small/b.ts", loc: 300, branches: 10 },
      // Filtered out: < 400 LOC
      { file: "plugins/gamma/src/low/a.ts", loc: 100, branches: 10 },
      { file: "plugins/gamma/src/low/b.ts", loc: 100, branches: 10 },
      { file: "plugins/gamma/src/low/c.ts", loc: 100, branches: 10 },
      // Ignored: scripts/ and test files
      { file: "scripts/bench/a.ts", loc: 300, branches: 20 },
      { file: "scripts/bench/b.ts", loc: 300, branches: 20 },
      { file: "scripts/bench/c.ts", loc: 300, branches: 20 },
      { file: "plugins/gamma/src/low/a.test.ts", loc: 500, branches: 50 },
    ];
    const churn = new Map([
      ["plugins/alpha/src/mirror/a.ts", 5],
      ["plugins/alpha/src/mirror/tiny.ts", 2],
      ["packages/core/src/a.ts", 1],
    ]);

    const result = computeSubsystems(files, churn);
    expect(result.map((r) => r.subsystem)).toEqual([
      "plugins/alpha/src/mirror",
      "packages/core/src",
    ]);
    expect(result[0]).toEqual({
      subsystem: "plugins/alpha/src/mirror",
      files: 3,
      tinyFiles: 1,
      loc: 450,
      branches: 65,
      churn: 7,
      score: Math.round(450 * (1 + 65 / 450) * (1 + 1 / 3) * Math.log2(4)),
    });
    expect(result[1]?.tinyFiles).toBe(0);
    expect(result[1]?.churn).toBe(1);
    expect(computeSubsystems(files, churn, 1)).toHaveLength(1);
  });

  test("computeCrossPluginPatterns clusters shared plugin suffixes and excludes i18n dictionaries/errors", () => {
    const files = [
      // Qualifies: 4 plugins, 120 LOC
      { file: "plugins/delta/src/i18n/index.ts", loc: 30 },
      { file: "plugins/alpha/src/i18n/index.ts", loc: 30 },
      { file: "plugins/charlie/src/i18n/index.ts", loc: 30 },
      { file: "plugins/bravo/src/i18n/index.ts", loc: 30 },
      // Qualifies: 3 plugins, 90 LOC
      { file: "plugins/a/src/i18n/server-errors.ts", loc: 30 },
      { file: "plugins/b/src/i18n/server-errors.ts", loc: 30 },
      { file: "plugins/c/src/i18n/server-errors.ts", loc: 30 },
      // Excluded: i18n/dictionaries/ and i18n/errors/
      { file: "plugins/a/src/i18n/dictionaries/en.ts", loc: 100 },
      { file: "plugins/b/src/i18n/dictionaries/en.ts", loc: 100 },
      { file: "plugins/c/src/i18n/dictionaries/en.ts", loc: 100 },
      { file: "plugins/a/src/i18n/errors/en.ts", loc: 80 },
      { file: "plugins/b/src/i18n/errors/en.ts", loc: 80 },
      { file: "plugins/c/src/i18n/errors/en.ts", loc: 80 },
      // Filtered out: < 60 LOC
      { file: "plugins/a/src/lib/tiny.ts", loc: 15 },
      { file: "plugins/b/src/lib/tiny.ts", loc: 15 },
      { file: "plugins/c/src/lib/tiny.ts", loc: 15 },
      // Filtered out: < 3 files
      { file: "plugins/a/src/lib/pair.ts", loc: 50 },
      { file: "plugins/b/src/lib/pair.ts", loc: 50 },
      // Ignored: packages/ and test files
      { file: "packages/a/src/i18n/index.ts", loc: 50 },
      { file: "plugins/a/src/i18n/index.test.ts", loc: 50 },
      { file: "plugins/b/src/i18n/index.test.ts", loc: 50 },
      { file: "plugins/c/src/i18n/index.test.ts", loc: 50 },
    ];

    const result = computeCrossPluginPatterns(files);
    expect(result).toEqual([
      {
        pattern: "src/i18n/index.ts",
        count: 4,
        totalLoc: 120,
        files: [
          "plugins/alpha/src/i18n/index.ts",
          "plugins/bravo/src/i18n/index.ts",
          "plugins/charlie/src/i18n/index.ts",
          "plugins/delta/src/i18n/index.ts",
        ],
      },
      {
        pattern: "src/i18n/server-errors.ts",
        count: 3,
        totalLoc: 90,
        files: [
          "plugins/a/src/i18n/server-errors.ts",
          "plugins/b/src/i18n/server-errors.ts",
          "plugins/c/src/i18n/server-errors.ts",
        ],
      },
    ]);
    expect(computeCrossPluginPatterns(files, 1)).toHaveLength(1);
  });

  test("compareReports, renderPrComment, and buildDashboardSite support codeHealth snapshots", () => {
    const makeHealth = (
      srcLoc: number,
      testLoc: number,
      dupPct: number,
      unusedFiles: number,
    ): CodeHealthReport => ({
      summary: {
        srcFiles: 100,
        srcLoc,
        testFiles: 40,
        testLoc,
        testSrcRatio: Number((testLoc / srcLoc).toFixed(3)),
        churnWindowDays: 30,
      },
      hotspots: [
        {
          file: "plugins/r2-mirror/src/mirror/plan.ts",
          score: 20108,
          churn: 22,
          loc: 796,
          branches: 118,
        },
      ],
      subsystems: [
        {
          subsystem: "plugins/r2-mirror/src/mirror",
          files: 12,
          tinyFiles: 3,
          loc: 2400,
          branches: 320,
          churn: 45,
          score: 12580,
        },
      ],
      crossPluginPatterns: [
        {
          pattern: "src/i18n/index.ts",
          count: 4,
          totalLoc: 180,
          files: [
            "plugins/a/src/i18n/index.ts",
            "plugins/b/src/i18n/index.ts",
            "plugins/c/src/i18n/index.ts",
            "plugins/d/src/i18n/index.ts",
          ],
        },
      ],
      knip: {
        available: true,
        totalIssues: 10 + unusedFiles,
        unusedFiles,
        unusedExports: 5,
        unusedTypes: 3,
        unusedDeps: 2,
        unlistedDeps: 0,
        duplicates: 0,
        topFiles: [{ file: "scripts/dead.ts", issues: 3, kinds: ["files", "exports"] }],
      },
      jscpd: {
        available: true,
        clones: 12,
        duplicatedLines: 200,
        totalLines: 10000,
        percentage: dupPct,
        topClones: [
          {
            firstFile: "plugins/a.ts",
            firstStartLine: 10,
            firstEndLine: 25,
            secondFile: "plugins/b.ts",
            secondStartLine: 30,
            secondEndLine: 45,
            lines: 16,
          },
        ],
      },
    });

    const base = makeReport({ codeHealth: makeHealth(50000, 30000, 2.0, 2) });
    const curr = makeReport({ codeHealth: makeHealth(48000, 32000, 2.8, 4) });
    const cmp = compareReports(curr, base);
    expect(cmp.codeHealth.find((m) => m.id === "health/src_loc")?.delta).toBe(-2000);
    expect(cmp.codeHealth.find((m) => m.id === "health/test_loc")?.higherIsBetter).toBe(true);
    expect(cmp.warnings.some((w) => w.includes("health/jscpd_dup_pct"))).toBe(true);
    expect(cmp.warnings.some((w) => w.includes("health/knip_unused_files"))).toBe(true);

    const md = toMarkdownSummary(curr);
    expect(md).toContain("### Code Health & Entropy");
    expect(md).toContain("plugins/r2-mirror/src/mirror/plan.ts");
    expect(md).toContain("Top 1 High-Entropy Subsystems (L2 Targets)");
    expect(md).toContain("12 (3)");
    expect(md).toContain("Top 1 Cross-Plugin Boilerplate Clusters (L3 Targets)");
    expect(md).toContain("`src/i18n/index.ts`");
    expect(md).toContain("(+1)");

    const comment = renderPrComment(
      curr,
      {
        sha: "1111111abcdef",
        shortSha: "1111111",
        timestamp: "2026-12-22T00:00:00.000Z",
        message: "base",
        ref: "main",
        report: base,
      },
      { headSha: "2222222abcdef" },
    );
    expect(comment).toContain("#### Code Health & Entropy");
    expect(comment).toContain("health/src_loc");

    const dir = mkdtempSync(join(tmpdir(), "rin-bench-health-site-"));
    try {
      const history = appendSnapshot(null, {
        sha: "abc1234567",
        shortSha: "abc1234",
        timestamp: "2026-12-23T00:00:00.000Z",
        message: "health snapshot",
        ref: "main",
        report: curr,
      });
      buildDashboardSite(history, dir);
      const html = readFileSync(join(dir, "index.html"), "utf8");
      const css = readFileSync(join(dir, "styles.css"), "utf8");
      const js = readFileSync(join(dir, "app.js"), "utf8");
      expect(html).toContain('data-tab="health"');
      expect(html).toContain("health-view-wrap");
      expect(css).not.toMatch(/border-left|border-inline-start/);
      expect(js).not.toContain("innerHTML");
      expect(js).toContain("health/src_loc");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("measureCodeHealth runs end-to-end with knip and jscpd on rin", async () => {
    const rinRoot = join(import.meta.dir, "../..");
    const report = await measureCodeHealth(rinRoot);
    expect(report.summary.srcLoc).toBeGreaterThan(10_000);
    expect(report.summary.testLoc).toBeGreaterThan(5_000);
    expect(report.summary.testSrcRatio).toBeGreaterThan(0);
    expect(report.hotspots.length).toBeGreaterThan(0);
    expect(report.hotspots.length).toBeLessThanOrEqual(10);
    expect(report.subsystems?.length ?? 0).toBeGreaterThan(0);
    expect(report.subsystems?.length ?? 0).toBeLessThanOrEqual(10);
    expect(report.crossPluginPatterns?.length ?? 0).toBeGreaterThan(0);
    expect(report.crossPluginPatterns?.length ?? 0).toBeLessThanOrEqual(10);
    expect(report.knip.available).toBe(true);
    expect(report.jscpd.available).toBe(true);
    expect(report.jscpd.totalLines).toBeGreaterThan(0);
  });
});
