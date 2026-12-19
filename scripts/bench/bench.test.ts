import { describe, expect, test } from "bun:test";
import { collectCoreClientFiles, parseAdminEntryAssets } from "./bundle-sizes.ts";
import {
  type BenchReport,
  computeLatencyStats,
  toBmfV0,
  toBmfV1,
  toMarkdownSummary,
} from "./types.ts";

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
      "_shared.js": {
        file: "assets/shared.js",
      },
      "_shiki.js": {
        file: "assets/shiki.js",
      },
      "_mermaid.js": {
        file: "assets/mermaid.js",
      },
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

  test("formats BMF v1, BMF v0, and Markdown summary cleanly", () => {
    const report: BenchReport = {
      generatedAt: "2026-12-19T00:00:00.000Z",
      bundles: [
        {
          name: "bundle/worker/entry",
          category: "core",
          rawBytes: 2048,
          gzipBytes: 1024,
          files: 1,
        },
        { name: "plugin/tags", category: "plugin", rawBytes: 4096, gzipBytes: 1536, files: 2 },
      ],
      d1: [{ name: "perf/d1/api-site", roundtrips: 2, queries: 3 }],
      latency: [
        {
          name: "perf/api/site",
          stats: computeLatencyStats([1_000_000, 2_000_000, 3_000_000]),
        },
      ],
    };

    const v1 = toBmfV1(report);
    expect(v1["bundle/worker/entry"]?.[0]?.measures["gzip-bytes"]?.value).toBe(1024);
    expect(v1["perf/d1/api-site"]?.[0]?.measures["d1-roundtrips"]?.value).toBe(2);
    expect(v1["perf/api/site"]?.[0]?.measures.latency?.median).toBe(2_000_000);

    const v0 = toBmfV0(report);
    expect(v0["bundle/worker/entry"]?.["raw-bytes"]?.value).toBe(2048);
    expect(v0["perf/api/site"]?.latency).toEqual({
      value: 2_000_000,
      lower_value: 1_500_000,
      upper_value: 2_500_000,
    });

    const md = toMarkdownSummary(report);
    expect(md).toContain("bundle/worker/entry");
    expect(md).toContain("plugin/tags");
    expect(md).toContain("perf/d1/api-site");
    expect(md).toContain("perf/api/site");
  });
});
