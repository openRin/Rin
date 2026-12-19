import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  GIANT_RAW_BYTES,
  HERO_COVER_BYTES,
  UNVARIED_LAZY_BYTES,
  VARIANT_BYTE_SIZES,
} from "./images.ts";
import { NetworkMetricsCollector } from "./metrics.ts";
import {
  type DomHealthSnapshot,
  evaluateAdminColdLoad,
  evaluateDomHealth,
  evaluateHomeSsr,
  evaluateMegaFirstScreen,
  evaluateMegaFullScroll,
  evaluateMegaMobileFullScroll,
  extractVariantWidth,
  formatSummaryMarkdown,
} from "./report.ts";
import { type StressServerHandle, startStressServer } from "./server.ts";

let server: StressServerHandle;
let tempFixtureRoot: string | null = null;

function createTempFixtureRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "rin-stress-fixture-"));
  const webClientDir = join(root, ".rin/dist/web/client");
  const webAssetsDir = join(webClientDir, "assets");
  const viteDir = join(webClientDir, ".vite");
  const adminDir = join(root, ".rin/dist/admin");
  mkdirSync(webAssetsDir, { recursive: true });
  mkdirSync(viteDir, { recursive: true });
  mkdirSync(adminDir, { recursive: true });

  writeFileSync(
    join(viteDir, "manifest.json"),
    JSON.stringify({
      "generated/enhancer.ts": { file: "assets/enhancer-test.js", isEntry: true },
      "generated/main.less": { file: "assets/main-test.css", isEntry: true },
      "generated/styles/theme-classic.less": {
        file: "assets/theme-classic-test.css",
        isEntry: true,
      },
    }),
  );
  // Make assets >256 bytes so gzip compression triggers identically to real builds.
  writeFileSync(
    join(webAssetsDir, "enhancer-test.js"),
    `export const ok = true;\n${"// enhancer fixture padding\n".repeat(16)}`,
  );
  writeFileSync(
    join(webAssetsDir, "main-test.css"),
    `.rin-prose{line-height:1.6}\n${"/* main fixture padding */\n".repeat(16)}`,
  );
  writeFileSync(
    join(webAssetsDir, "theme-classic-test.css"),
    `.classic-body{margin:0}\n${"/* theme fixture padding */\n".repeat(16)}`,
  );
  writeFileSync(
    join(adminDir, "index.html"),
    '<!doctype html><html><body><div id="app"></div></body></html>',
  );
  return root;
}

beforeAll(async () => {
  const repoRoot = resolve(import.meta.dir, "../..");
  const hasRealDist = existsSync(join(repoRoot, ".rin/dist/web/client/.vite/manifest.json"));
  const root = hasRealDist ? repoRoot : createTempFixtureRoot();
  if (!hasRealDist) tempFixtureRoot = root;
  server = await startStressServer(root);
});

afterAll(() => {
  server?.stop();
  if (tempFixtureRoot) {
    rmSync(tempFixtureRoot, { recursive: true, force: true });
  }
});

describe("stress-frontend server", () => {
  it("streams 200 MiB giant image metadata without allocating 200 MiB and handles early cancel", async () => {
    const head = await fetch(`${server.url}/stress-media/giant-200mb-1.png`, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("content-type")).toBe("image/png");
    expect(head.headers.get("content-length")).toBe(String(GIANT_RAW_BYTES));

    const res = await fetch(`${server.url}/stress-media/giant-200mb-1.png`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-length")).toBe(String(GIANT_RAW_BYTES));
    const reader = res.body?.getReader();
    expect(reader).toBeDefined();
    const first = await reader?.read();
    expect(first?.done).toBe(false);
    // Valid PNG signature bytes
    expect(Array.from(first?.value?.subarray(0, 8) ?? [])).toEqual([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ]);
    await reader?.cancel();
  });

  it("supports Range requests on synthetic streams", async () => {
    const res = await fetch(`${server.url}/stress-media/giant-200mb-2.png`, {
      headers: { Range: "bytes=0-15" },
    });
    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe(`bytes 0-15/${GIANT_RAW_BYTES}`);
    expect(res.headers.get("content-length")).toBe("16");
    const buf = new Uint8Array(await res.arrayBuffer());
    expect(buf.byteLength).toBe(16);
  });

  it("serves exact responsive variants and lazy/hero image sizes", async () => {
    for (const [w, expectedBytes] of Object.entries(VARIANT_BYTE_SIZES)) {
      const res = await fetch(`${server.url}/stress-media/giant-200mb-3.png?w=${w}`);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-length")).toBe(String(expectedBytes));
      const buf = new Uint8Array(await res.arrayBuffer());
      expect(buf.byteLength).toBe(expectedBytes);
    }

    const lazyHead = await fetch(`${server.url}/stress-media/unvaried-lazy-20mb.png`, {
      method: "HEAD",
    });
    expect(lazyHead.status).toBe(200);
    expect(lazyHead.headers.get("content-length")).toBe(String(UNVARIED_LAZY_BYTES));

    const heroRes = await fetch(`${server.url}/stress-media/hero-cover.png`);
    expect(heroRes.status).toBe(200);
    expect((await heroRes.arrayBuffer()).byteLength).toBe(HERO_COVER_BYTES);
  });

  it("renders mega-article HTML referencing real built manifest assets", async () => {
    const res = await fetch(`${server.url}/stress/mega-article`, {
      headers: { "Accept-Encoding": "gzip" },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-encoding")).toBe("gzip");
    const html = await res.text();
    expect(html.length).toBeGreaterThan(50 * 1024);
    expect(html).toContain(server.assets.enhancerJs);
    expect(html).toContain(server.assets.mainCss);
    expect(html).toContain(server.assets.themeClassicCss);
    expect(html).toContain('data-language="ts"');
    expect(html).toContain('data-language="python"');
    expect(html).toContain('data-language="sql"');
    expect(html).toContain('data-language="mermaid"');
    expect(html).toContain("data-rin-math=");
    expect(html).toContain('src="/stress-media/unvaried-lazy-20mb.png"');
    expect((html.match(/giant-200mb-\d+\.png\?w=768/g) ?? []).length).toBe(15);

    const jsRes = await fetch(`${server.url}${server.assets.enhancerJs}`, {
      headers: { "Accept-Encoding": "gzip" },
    });
    expect(jsRes.status).toBe(200);
    expect(jsRes.headers.get("content-encoding")).toBe("gzip");
    expect(jsRes.headers.get("cache-control")).toContain("immutable");
  });

  it("serves home SSR HTML and admin SPA + mock bootstrap", async () => {
    const homeHtml = await (await fetch(`${server.url}/stress/home`)).text();
    expect((homeHtml.match(/classic-entry-card/g) ?? []).length).toBe(10);
    expect(homeHtml).toContain("data-rin-blurhash=");

    const adminHtml = await (await fetch(`${server.url}/admin/`)).text();
    expect(adminHtml).toContain('<div id="app"></div>');

    const bootstrap = (await (await fetch(`${server.url}/api/v1/admin/bootstrap`)).json()) as {
      initialized: boolean;
      user: { role: string };
    };
    expect(bootstrap.initialized).toBe(true);
    expect(bootstrap.user.role).toBe("admin");
  });
});

describe("stress-frontend metrics & assertions", () => {
  it("aggregates CDP events and enforces first-screen / full-scroll budgets", () => {
    const c = new NetworkMetricsCollector();
    const record = (id: string, url: string, type: string, encoded: number, decoded: number) => {
      c.onRequestWillBeSent({ requestId: id, request: { url, method: "GET" }, type });
      c.onResponseReceived({
        requestId: id,
        type,
        response: { url, status: 200, encodedDataLength: 200 },
      });
      c.onDataReceived({ requestId: id, dataLength: decoded, encodedDataLength: encoded });
      c.onLoadingFinished({ requestId: id, encodedDataLength: encoded });
    };

    record("1", "http://127.0.0.1/assets/enhancer-abc.js", "Script", 12_000, 35_000);
    record("2", "http://127.0.0.1/assets/main-abc.css", "Stylesheet", 8_000, 40_000);
    record("3", "http://127.0.0.1/stress-media/hero-cover.png", "Image", 60_000, 60_000);

    const first = c.snapshot();
    expect(first.totalRequests).toBe(3);
    expect(first.jsCssEncodedBytes).toBe(20_000);
    expect(first.jsCssDecodedBytes).toBe(75_000);
    expect(evaluateMegaFirstScreen(first, []).every((a) => a.passed)).toBe(true);
    expect(evaluateHomeSsr(first, []).every((a) => a.passed)).toBe(true);
    expect(evaluateAdminColdLoad(first, []).every((a) => a.passed)).toBe(true);

    // Simulate scrolling into lazy variants + unvaried 20 MiB + Shiki/KaTeX/Mermaid
    for (let i = 1; i <= 15; i += 1) {
      record(
        `v${i}`,
        `http://127.0.0.1/stress-media/giant-200mb-${i}.png?w=768`,
        "Image",
        80_000,
        80_000,
      );
    }
    record(
      "u1",
      "http://127.0.0.1/stress-media/unvaried-lazy-20mb.png",
      "Image",
      UNVARIED_LAZY_BYTES,
      UNVARIED_LAZY_BYTES,
    );
    record("s1", "http://127.0.0.1/assets/prose-shiki-1.js", "Script", 30_000, 90_000);
    record("k1", "http://127.0.0.1/assets/prose-katex-1.js", "Script", 80_000, 260_000);
    record("m1", "http://127.0.0.1/assets/prose-mermaid-1.js", "Script", 250_000, 900_000);

    const full = c.snapshot();
    expect(full.giantRaw.count).toBe(0);
    expect(full.giantVariant.count).toBe(15);
    expect(full.unvariedLazy.count).toBe(1);
    expect(evaluateMegaFullScroll(full, []).every((a) => a.passed)).toBe(true);

    // Verify raw giant hit fails both first-screen and full-scroll guards
    record(
      "raw",
      "http://127.0.0.1/stress-media/giant-200mb-1.png",
      "Image",
      GIANT_RAW_BYTES,
      GIANT_RAW_BYTES,
    );
    const bad = c.snapshot();
    expect(evaluateMegaFirstScreen(bad, []).some((a) => !a.passed)).toBe(true);
    expect(evaluateMegaFullScroll(bad, []).some((a) => !a.passed)).toBe(true);

    const md = formatSummaryMarkdown([
      { name: "First", snapshot: first, errors: [], assertions: [], passed: true },
      {
        name: "Bad",
        snapshot: bad,
        errors: ["oops"],
        assertions: evaluateMegaFirstScreen(bad, ["oops"]),
        passed: false,
      },
    ]);
    expect(md).toContain("Frontend Real-Browser Stress Summary");
    expect(md).toContain("Failed Assertions");
  });

  it("evaluates mobile responsive variant widths and rejects w=1200 leaks", () => {
    const record = (
      c: NetworkMetricsCollector,
      id: string,
      url: string,
      type: string,
      encoded: number,
      decoded: number,
    ) => {
      c.onRequestWillBeSent({ requestId: id, request: { url, method: "GET" }, type });
      c.onResponseReceived({
        requestId: id,
        type,
        response: { url, status: 200, encodedDataLength: 200 },
      });
      c.onDataReceived({ requestId: id, dataLength: decoded, encodedDataLength: encoded });
      c.onLoadingFinished({ requestId: id, encodedDataLength: encoded });
    };

    const seedBase = (c: NetworkMetricsCollector) => {
      record(
        c,
        "u1",
        "http://127.0.0.1/stress-media/unvaried-lazy-20mb.png",
        "Image",
        UNVARIED_LAZY_BYTES,
        UNVARIED_LAZY_BYTES,
      );
      record(c, "s1", "http://127.0.0.1/assets/prose-shiki-1.js", "Script", 30_000, 90_000);
      record(c, "k1", "http://127.0.0.1/assets/prose-katex-1.js", "Script", 80_000, 260_000);
      record(c, "m1", "http://127.0.0.1/assets/prose-mermaid-1.js", "Script", 250_000, 900_000);
    };

    const cleanDom: DomHealthSnapshot = {
      totalImages: 17,
      brokenImages: 0,
      brokenImageSrcs: [],
      stuckBlurHashCanvases: 0,
    };

    // Valid mobile run: mix of w=480 and w=768 across all 15 giant plates.
    const okCollector = new NetworkMetricsCollector();
    seedBase(okCollector);
    for (let i = 1; i <= 15; i += 1) {
      const w = i <= 12 ? 480 : 768;
      record(
        okCollector,
        `v${i}`,
        `http://127.0.0.1/stress-media/giant-200mb-${i}.png?w=${w}`,
        "Image",
        40_000,
        40_000,
      );
    }
    const okSnap = okCollector.snapshot();
    const okChecks = evaluateMegaMobileFullScroll(okSnap, [], cleanDom);
    expect(okChecks.every((a) => a.passed)).toBe(true);

    // Invalid mobile run: a single w=1200 slips through.
    const leakCollector = new NetworkMetricsCollector();
    seedBase(leakCollector);
    for (let i = 1; i <= 15; i += 1) {
      const w = i === 7 ? 1200 : 480;
      record(
        leakCollector,
        `v${i}`,
        `http://127.0.0.1/stress-media/giant-200mb-${i}.png?w=${w}`,
        "Image",
        40_000,
        40_000,
      );
    }
    const leakChecks = evaluateMegaMobileFullScroll(leakCollector.snapshot(), [], cleanDom);
    const mobileGuard = leakChecks.find((a) => a.label.includes("0 w=1200"));
    expect(mobileGuard?.passed).toBe(false);
    expect(mobileGuard?.detail).toContain("w1200=1");

    // Helper checks.
    expect(extractVariantWidth("/stress-media/giant-200mb-1.png?w=480")).toBe(480);
    expect(extractVariantWidth("/stress-media/giant-200mb-1.png?foo=1&w=768")).toBe(768);
    expect(extractVariantWidth("/stress-media/giant-200mb-1.png")).toBeNull();

    const mdWithDom = formatSummaryMarkdown([
      {
        name: "Mega Article Mobile (Full Scroll)",
        snapshot: okSnap,
        errors: [],
        assertions: okChecks,
        passed: true,
        dom: cleanDom,
      },
    ]);
    expect(mdWithDom).toContain("DOM Health (Images & BlurHash)");
    expect(mdWithDom).toContain("w=480, w=768");
  });

  it("enforces decoded images and cleared BlurHash canvases", () => {
    const clean = evaluateDomHealth({
      totalImages: 10,
      brokenImages: 0,
      brokenImageSrcs: [],
      stuckBlurHashCanvases: 0,
    });
    expect(clean.every((a) => a.passed)).toBe(true);

    const broken = evaluateDomHealth({
      totalImages: 10,
      brokenImages: 2,
      brokenImageSrcs: ["/a.png", "/b.png"],
      stuckBlurHashCanvases: 0,
    });
    expect(broken[0]?.passed).toBe(false);
    expect(broken[1]?.passed).toBe(true);

    const stuck = evaluateDomHealth({
      totalImages: 10,
      brokenImages: 0,
      brokenImageSrcs: [],
      stuckBlurHashCanvases: 3,
    });
    expect(stuck[0]?.passed).toBe(true);
    expect(stuck[1]?.passed).toBe(false);
  });
});
