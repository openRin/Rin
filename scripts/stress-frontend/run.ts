import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
  type BrowserLike,
  type CdpDataReceived,
  type CdpLoadingFailed,
  type CdpLoadingFinished,
  type CdpRequestWillBeSent,
  type CdpResponseReceived,
  type CdpSessionLike,
  loadPlaywrightCore,
  type PageLike,
} from "./cdp.ts";
import { NetworkMetricsCollector } from "./metrics.ts";
import {
  evaluateAdminColdLoad,
  evaluateHomeSsr,
  evaluateMegaFirstScreen,
  evaluateMegaFullScroll,
  formatSummaryMarkdown,
  type ScenarioResult,
} from "./report.ts";
import { startStressServer } from "./server.ts";

interface CliOptions {
  summaryPath?: string;
  only?: "mega" | "home" | "admin";
}

function parseArgs(argv: readonly string[]): CliOptions {
  const opts: CliOptions = {};
  for (const arg of argv) {
    if (arg.startsWith("--summary=")) {
      opts.summaryPath = arg.slice("--summary=".length);
    } else if (arg.startsWith("--only=")) {
      const value = arg.slice("--only=".length);
      if (value === "mega" || value === "home" || value === "admin") {
        opts.only = value;
      }
    }
  }
  return opts;
}

function attachCollector(cdp: CdpSessionLike, collector: NetworkMetricsCollector): void {
  cdp.on("Network.requestWillBeSent", (payload) => {
    collector.onRequestWillBeSent(payload as CdpRequestWillBeSent);
  });
  cdp.on("Network.responseReceived", (payload) => {
    collector.onResponseReceived(payload as CdpResponseReceived);
  });
  cdp.on("Network.dataReceived", (payload) => {
    collector.onDataReceived(payload as CdpDataReceived);
  });
  cdp.on("Network.loadingFinished", (payload) => {
    collector.onLoadingFinished(payload as CdpLoadingFinished);
  });
  cdp.on("Network.loadingFailed", (payload) => {
    collector.onLoadingFailed(payload as CdpLoadingFailed);
  });
}

function attachErrorListeners(page: PageLike, errors: string[]): void {
  page.on("pageerror", (err) => {
    errors.push(`pageerror: ${err.message}`);
  });
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      errors.push(`console.error: ${msg.text()}`);
    }
  });
}

async function createInstrumentedSession(browser: BrowserLike): Promise<{
  context: Awaited<ReturnType<BrowserLike["newContext"]>>;
  page: PageLike;
  cdp: CdpSessionLike;
  collector: NetworkMetricsCollector;
  errors: string[];
}> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await context.newPage();
  await page.setViewportSize({ width: 1280, height: 720 });
  const cdp = await context.newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });

  const collector = new NetworkMetricsCollector();
  const errors: string[] = [];
  attachCollector(cdp, collector);
  attachErrorListeners(page, errors);
  return { context, page, cdp, collector, errors };
}

async function waitForSettle(page: PageLike, ms = 350): Promise<void> {
  await page.waitForLoadState("networkidle", { timeout: 30_000 }).catch(() => {});
  await page.waitForTimeout(ms);
}

async function stepScrollToBottom(page: PageLike): Promise<void> {
  let y = 0;
  for (let step = 0; step < 200; step += 1) {
    const metrics = await page.evaluate((nextY: number) => {
      window.scrollTo({ top: nextY, behavior: "instant" });
      return {
        scrollY: window.scrollY,
        innerHeight: window.innerHeight,
        scrollHeight: document.documentElement.scrollHeight,
      };
    }, y);
    await page.waitForTimeout(200);
    if (metrics.scrollY + metrics.innerHeight >= metrics.scrollHeight - 4) {
      break;
    }
    y += 600;
  }
  // Wait for lazy images & dynamic chunks (Shiki/KaTeX/Mermaid + 20 MiB stream) to finish.
  await page.waitForLoadState("networkidle", { timeout: 30_000 }).catch(() => {});
  await page
    .evaluate(async () => {
      const imgs = Array.from(document.querySelectorAll("img"));
      await Promise.all(
        imgs.map((img) => {
          if (img.complete) return Promise.resolve();
          return new Promise<void>((resolve) => {
            const done = () => resolve();
            img.addEventListener("load", done, { once: true });
            img.addEventListener("error", done, { once: true });
            setTimeout(done, 15_000);
          });
        }),
      );
    })
    .catch(() => {});
  await waitForSettle(page, 600);
}

async function runMegaArticleScenario(
  browser: BrowserLike,
  baseUrl: string,
): Promise<ScenarioResult[]> {
  const { context, page, cdp, collector, errors } = await createInstrumentedSession(browser);
  try {
    await page.goto(`${baseUrl}/stress/mega-article`, {
      waitUntil: "networkidle",
      timeout: 30_000,
    });
    await waitForSettle(page, 400);

    const firstSnapshot = collector.snapshot();
    const firstErrors = [...errors];
    const firstAssertions = evaluateMegaFirstScreen(firstSnapshot, firstErrors);

    await stepScrollToBottom(page);

    const fullSnapshot = collector.snapshot();
    const fullErrors = [...errors];
    const fullAssertions = evaluateMegaFullScroll(fullSnapshot, fullErrors);

    return [
      {
        name: "Mega Article (First Screen)",
        snapshot: firstSnapshot,
        errors: firstErrors,
        assertions: firstAssertions,
        passed: firstAssertions.every((a) => a.passed),
      },
      {
        name: "Mega Article (Full Scroll)",
        snapshot: fullSnapshot,
        errors: fullErrors,
        assertions: fullAssertions,
        passed: fullAssertions.every((a) => a.passed),
      },
    ];
  } finally {
    await cdp.detach().catch(() => {});
    await context.close().catch(() => {});
  }
}

async function runSimpleColdLoadScenario(
  browser: BrowserLike,
  name: string,
  url: string,
  evaluate: typeof evaluateHomeSsr,
): Promise<ScenarioResult> {
  const { context, page, cdp, collector, errors } = await createInstrumentedSession(browser);
  try {
    await page.goto(url, { waitUntil: "networkidle", timeout: 30_000 });
    await waitForSettle(page, 500);

    const snapshot = collector.snapshot();
    const errCopy = [...errors];
    const assertions = evaluate(snapshot, errCopy);
    return {
      name,
      snapshot,
      errors: errCopy,
      assertions,
      passed: assertions.every((a) => a.passed),
    };
  } finally {
    await cdp.detach().catch(() => {});
    await context.close().catch(() => {});
  }
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  const server = await startStressServer();
  let browser: BrowserLike | null = null;
  let connectedExternally = false;

  try {
    const pw = await loadPlaywrightCore();
    const cdpUrl = process.env.STRESS_CDP_URL?.trim();
    if (cdpUrl) {
      connectedExternally = true;
      browser = await pw.chromium.connectOverCDP(cdpUrl);
    } else {
      const executablePath = process.env.STRESS_CHROME_PATH?.trim() || undefined;
      browser = await pw.chromium.launch({
        headless: true,
        ...(executablePath ? { executablePath } : {}),
        args: ["--no-sandbox", "--disable-dev-shm-usage"],
      });
    }

    const results: ScenarioResult[] = [];
    if (!opts.only || opts.only === "mega") {
      results.push(...(await runMegaArticleScenario(browser, server.url)));
    }
    if (!opts.only || opts.only === "home") {
      results.push(
        await runSimpleColdLoadScenario(
          browser,
          "Home SSR",
          `${server.url}/stress/home`,
          evaluateHomeSsr,
        ),
      );
    }
    if (!opts.only || opts.only === "admin") {
      results.push(
        await runSimpleColdLoadScenario(
          browser,
          "Admin Cold Load",
          `${server.url}/admin/`,
          evaluateAdminColdLoad,
        ),
      );
    }

    const markdown = formatSummaryMarkdown(results);
    process.stdout.write(markdown);

    if (opts.summaryPath) {
      const outPath = resolve(process.cwd(), opts.summaryPath);
      mkdirSync(dirname(outPath), { recursive: true });
      writeFileSync(outPath, markdown, "utf8");
    }

    const allPassed = results.every((r) => r.passed);
    if (!allPassed) {
      process.exitCode = 1;
    }
  } finally {
    if (browser && !connectedExternally) {
      await browser.close().catch(() => {});
    }
    server.stop();
  }
}

if (import.meta.main) {
  main().catch((err) => {
    console.error("[stress-frontend] Fatal error:", err);
    process.exit(1);
  });
}
