import { NetworkMetricsCollector } from "./metrics.ts";
import type { DomHealthSnapshot } from "./report.ts";

export interface CdpSessionLike {
  send(method: string, params?: Record<string, unknown>): Promise<unknown>;
  on(event: string, listener: (payload: unknown) => void): void;
  off?(event: string, listener: (payload: unknown) => void): void;
  detach(): Promise<void>;
}

export interface PageLike {
  setViewportSize(size: { width: number; height: number }): Promise<void>;
  goto(
    url: string,
    options?: { waitUntil?: "load" | "domcontentloaded" | "networkidle"; timeout?: number },
  ): Promise<unknown>;
  waitForLoadState(
    state?: "load" | "domcontentloaded" | "networkidle",
    options?: { timeout?: number },
  ): Promise<void>;
  waitForTimeout(timeout: number): Promise<void>;
  evaluate<R, A = unknown>(pageFunction: (arg: A) => R | Promise<R>, arg: A): Promise<R>;
  evaluate<R>(pageFunction: () => R | Promise<R>): Promise<R>;
  on(event: "console", listener: (msg: ConsoleMessageLike) => void): void;
  on(event: "pageerror", listener: (err: Error) => void): void;
  close(): Promise<void>;
}

export interface ConsoleMessageLike {
  type(): string;
  text(): string;
}

export interface BrowserContextLike {
  newPage(): Promise<PageLike>;
  newCDPSession(page: PageLike): Promise<CdpSessionLike>;
  close(): Promise<void>;
}

export interface ViewportSize {
  width: number;
  height: number;
}

export interface BrowserLike {
  newContext(options?: {
    viewport?: ViewportSize;
    deviceScaleFactor?: number;
  }): Promise<BrowserContextLike>;
  close(): Promise<void>;
}

export interface PlaywrightChromiumLike {
  launch(options?: {
    headless?: boolean;
    executablePath?: string;
    args?: string[];
  }): Promise<BrowserLike>;
  connectOverCDP(endpointURL: string): Promise<BrowserLike>;
}

export interface PlaywrightModuleLike {
  chromium: PlaywrightChromiumLike;
}

export interface CdpRequestWillBeSent {
  requestId: string;
  request: { url: string; method: string };
  type?: string;
}

export interface CdpResponseReceived {
  requestId: string;
  type?: string;
  response: {
    url: string;
    status: number;
    mimeType?: string;
    headers?: Record<string, string>;
    encodedDataLength?: number;
  };
}

export interface CdpDataReceived {
  requestId: string;
  dataLength: number;
  encodedDataLength: number;
}

export interface CdpLoadingFinished {
  requestId: string;
  encodedDataLength: number;
}

export interface CdpLoadingFailed {
  requestId: string;
  errorText?: string;
  canceled?: boolean;
}

export async function loadPlaywrightCore(): Promise<PlaywrightModuleLike> {
  const override = process.env.STRESS_PW_MODULE?.trim();
  const target = override || "playwright-core";
  const mod = (await import(/* @vite-ignore */ target)) as Partial<PlaywrightModuleLike> & {
    default?: Partial<PlaywrightModuleLike>;
  };
  const chromium = mod.chromium ?? mod.default?.chromium;
  if (!chromium) {
    throw new Error(
      `Failed to load playwright-core chromium from "${target}". Set STRESS_PW_MODULE or install playwright-core in an isolated dir.`,
    );
  }
  return { chromium };
}

export const DESKTOP_VIEWPORT: ViewportSize = { width: 1280, height: 720 };
export const MOBILE_VIEWPORT: ViewportSize = { width: 390, height: 844 };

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

export async function createInstrumentedSession(
  browser: BrowserLike,
  viewport: ViewportSize = DESKTOP_VIEWPORT,
  deviceScaleFactor = 1,
): Promise<{
  context: BrowserContextLike;
  page: PageLike;
  cdp: CdpSessionLike;
  collector: NetworkMetricsCollector;
  errors: string[];
}> {
  const context = await browser.newContext({ viewport, deviceScaleFactor });
  const page = await context.newPage();
  await page.setViewportSize(viewport);
  const cdp = await context.newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });

  const collector = new NetworkMetricsCollector();
  const errors: string[] = [];
  attachCollector(cdp, collector);
  attachErrorListeners(page, errors);
  return { context, page, cdp, collector, errors };
}

export async function waitForSettle(page: PageLike, ms = 350): Promise<void> {
  await page.waitForLoadState("networkidle", { timeout: 30_000 }).catch(() => {});
  await page.waitForTimeout(ms);
}

export async function waitForImagesLoaded(page: PageLike, timeoutMs = 15_000): Promise<void> {
  await page
    .evaluate(async (limitMs: number) => {
      const imgs = Array.from(document.querySelectorAll("img"));
      await Promise.all(
        imgs.map((img) => {
          if (img.complete) return Promise.resolve();
          return new Promise<void>((resolve) => {
            const done = () => resolve();
            img.addEventListener("load", done, { once: true });
            img.addEventListener("error", done, { once: true });
            setTimeout(done, limitMs);
          });
        }),
      );
    }, timeoutMs)
    .catch(() => {});
}

export async function stepScrollToBottom(page: PageLike): Promise<void> {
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
  await waitForImagesLoaded(page);
  await waitForSettle(page, 600);
}

export async function collectDomHealth(
  page: PageLike,
  blurHashSettleMs = 450,
): Promise<DomHealthSnapshot> {
  await waitForImagesLoaded(page);
  // Wait >350ms so the 260ms (+40ms teardown buffer) BlurHash fade-out removes canvases.
  await page.waitForTimeout(blurHashSettleMs);
  return page.evaluate(() => {
    const imgs = Array.from(document.querySelectorAll("img"));
    const brokenImageSrcs: string[] = [];
    for (const img of imgs) {
      if (!img.complete || img.naturalWidth <= 0) {
        brokenImageSrcs.push(img.currentSrc || img.getAttribute("src") || "<empty>");
      }
    }
    const stuckBlurHashCanvases = document.querySelectorAll("canvas.rin-blurhash-canvas").length;
    return {
      totalImages: imgs.length,
      brokenImages: brokenImageSrcs.length,
      brokenImageSrcs,
      stuckBlurHashCanvases,
    };
  });
}
