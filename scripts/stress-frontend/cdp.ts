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

export interface BrowserLike {
  newContext(options?: {
    viewport?: { width: number; height: number };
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
