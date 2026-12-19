import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
  type BrowserLike,
  collectDomHealth,
  createInstrumentedSession,
  DESKTOP_VIEWPORT,
  loadPlaywrightCore,
  MOBILE_VIEWPORT,
  stepScrollToBottom,
  type ViewportSize,
  waitForSettle,
} from "./cdp.ts";
import type { NetworkSnapshot } from "./metrics.ts";
import {
  type AssertionCheck,
  type DomHealthSnapshot,
  evaluateAdminColdLoad,
  evaluateHomeSsr,
  evaluateMegaFirstScreen,
  evaluateMegaFullScroll,
  evaluateMegaMobileFullScroll,
  formatSummaryMarkdown,
  type ScenarioResult,
} from "./report.ts";
import { startStressServer } from "./server.ts";

type ScenarioFilter = "mega" | "mega-mobile" | "home" | "admin";

interface CliOptions {
  summaryPath?: string;
  only?: ScenarioFilter;
}

function parseArgs(argv: readonly string[]): CliOptions {
  const opts: CliOptions = {};
  for (const arg of argv) {
    if (arg.startsWith("--summary=")) {
      opts.summaryPath = arg.slice("--summary=".length);
    } else if (arg.startsWith("--only=")) {
      const value = arg.slice("--only=".length);
      if (value === "mega" || value === "mega-mobile" || value === "home" || value === "admin") {
        opts.only = value;
      }
    }
  }
  return opts;
}

interface MegaScenarioConfig {
  firstScreenName: string;
  fullScrollName: string;
  viewport: ViewportSize;
  deviceScaleFactor: number;
  evaluateFullScroll: (
    snapshot: NetworkSnapshot,
    errors: string[],
    dom: DomHealthSnapshot,
  ) => AssertionCheck[];
}

async function runMegaArticleScenario(
  browser: BrowserLike,
  baseUrl: string,
  config: MegaScenarioConfig,
): Promise<ScenarioResult[]> {
  const { context, page, cdp, collector, errors } = await createInstrumentedSession(
    browser,
    config.viewport,
    config.deviceScaleFactor,
  );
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
    const dom = await collectDomHealth(page, 450);

    const fullSnapshot = collector.snapshot();
    const fullErrors = [...errors];
    const fullAssertions = config.evaluateFullScroll(fullSnapshot, fullErrors, dom);

    return [
      {
        name: config.firstScreenName,
        snapshot: firstSnapshot,
        errors: firstErrors,
        assertions: firstAssertions,
        passed: firstAssertions.every((a) => a.passed),
      },
      {
        name: config.fullScrollName,
        snapshot: fullSnapshot,
        errors: fullErrors,
        assertions: fullAssertions,
        passed: fullAssertions.every((a) => a.passed),
        dom,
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
  evaluate: (
    snapshot: NetworkSnapshot,
    errors: string[],
    dom?: DomHealthSnapshot,
  ) => AssertionCheck[],
  checkDom = false,
): Promise<ScenarioResult> {
  const { context, page, cdp, collector, errors } = await createInstrumentedSession(browser);
  try {
    await page.goto(url, { waitUntil: "networkidle", timeout: 30_000 });
    await waitForSettle(page, 500);
    const dom = checkDom ? await collectDomHealth(page, 450) : undefined;

    const snapshot = collector.snapshot();
    const errCopy = [...errors];
    const assertions = evaluate(snapshot, errCopy, dom);
    return {
      name,
      snapshot,
      errors: errCopy,
      assertions,
      passed: assertions.every((a) => a.passed),
      ...(dom ? { dom } : {}),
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
      results.push(
        ...(await runMegaArticleScenario(browser, server.url, {
          firstScreenName: "Mega Article (First Screen)",
          fullScrollName: "Mega Article (Full Scroll)",
          viewport: DESKTOP_VIEWPORT,
          deviceScaleFactor: 1,
          evaluateFullScroll: evaluateMegaFullScroll,
        })),
      );
    }
    if (!opts.only || opts.only === "mega-mobile") {
      results.push(
        ...(await runMegaArticleScenario(browser, server.url, {
          firstScreenName: "Mega Article Mobile (First Screen)",
          fullScrollName: "Mega Article Mobile (Full Scroll)",
          viewport: MOBILE_VIEWPORT,
          deviceScaleFactor: 1,
          evaluateFullScroll: evaluateMegaMobileFullScroll,
        })),
      );
    }
    if (!opts.only || opts.only === "home") {
      results.push(
        await runSimpleColdLoadScenario(
          browser,
          "Home SSR",
          `${server.url}/stress/home`,
          evaluateHomeSsr,
          true,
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
          false,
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
