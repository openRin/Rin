import type { BrowserMarkdownOptions, CompiledMarkdownResult } from "@openrin/markdown";
import type { SsrNode } from "@openrin/theme-sdk";

export interface CompiledStyleAsset {
  /** Relative asset path without leading slash, e.g. "assets/style.a1b2c3d4.css" */
  path: string;
  /** Public URL path including normalized base, e.g. "/docs/assets/style.a1b2c3d4.css" */
  href: string;
  css: string;
}

export interface RenderContext {
  route: string;
  base: string;
  styles: CompiledStyleAsset[];
  isDev: boolean;
}

export interface StaticRoute {
  path: string;
  render: (ctx: RenderContext) => SsrNode | string;
}

export interface ExtraFile {
  /** Output path relative to outDir (no leading slash), e.g. "assets/docs.12345678.js" */
  path: string;
  content: string | Uint8Array;
}

export interface StaticSiteConfig {
  outDir: string;
  base?: string;
  siteUrl?: string;
  publicDir?: string;
  styles?: string[];
  routes: StaticRoute[] | (() => Promise<StaticRoute[]> | StaticRoute[]);
  extraFiles?: ExtraFile[] | (() => Promise<ExtraFile[]> | ExtraFile[]);
  markdown?: BrowserMarkdownOptions;
  cleanUrls?: boolean;
  minifyCss?: boolean;
}

export interface MarkdownDocument {
  /** Path relative to scanned root, e.g. "guide/quick-start.md" */
  relativePath: string;
  /** Route slug relative to routePrefix, e.g. "guide/quick-start" or "" for index */
  slug: string;
  /** Full normalized route path without base, e.g. "/guide/quick-start" or "/" */
  routePath: string;
  title: string;
  description: string;
  order?: number;
  frontmatter: Record<string, unknown>;
  markdown: string;
  compiled: CompiledMarkdownResult;
}

export interface BuildReport {
  outDir: string;
  base: string;
  pageCount: number;
  assetCount: number;
  durationMs: number;
  styles: CompiledStyleAsset[];
}

export interface DevServer {
  url: string;
  port: number;
  close: () => Promise<void>;
}
