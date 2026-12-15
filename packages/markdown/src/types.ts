import type { EntryFeatures, RenderMode, TocItem } from "@openrin/contracts";

export const RENDER_VERSION = 2;

export interface CompiledMarkdownResult {
  renderedHtml: string;
  plainText: string;
  toc: TocItem[];
  features: EntryFeatures;
  renderVersion: number;
  renderMode: RenderMode;
}

export interface BrowserMarkdownOptions {
  /** Hook for Shiki/highlighter integration */
  highlightCode?: (code: string, lang: string) => Promise<string> | string;
  /** Hook for KaTeX math pre-rendering */
  renderMath?: (expression: string, displayMode: boolean) => Promise<string> | string;
  /** Hook for Mermaid SVG pre-rendering */
  renderMermaid?: (diagram: string) => Promise<string> | string;
}
