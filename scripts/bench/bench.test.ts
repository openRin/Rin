import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectCoreClientFiles, parseAdminEntryAssets } from "./bundle-sizes.ts";
import { compareReports, renderPrComment } from "./compare.ts";
import { buildDashboardSite } from "./dashboard.ts";
import { DASHBOARD_I18N, DASHBOARD_LOCALES } from "./dashboard-i18n.ts";
import { appendSnapshot, getLatestBaseline } from "./history.ts";
import {
  type BenchReport,
  type BenchSnapshot,
  computeLatencyStats,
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
      expect(js).not.toContain("innerHTML");
      expect(js).toContain("const I18N = ");
      expect(js).toContain("基准测试");
      expect(js).toContain("ベンチマーク");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("DASHBOARD_I18N maintains exact key parity across all 4 locales", () => {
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
  });
});
