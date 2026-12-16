import type { EntryFeatures, RenderMode, TocItem } from "@openrin/contracts";

/**
 * Monotonically incremented whenever the Markdown HTML output or sanitization
 * semantics change in a way that benefits from re-rendering cached entries:
 * - v1: Initial Markdown HTML render
 * - v2: Callout cards and syntax highlighting
 * - v3: Self-closing callout SVG fix and main-aligned callout markup
 */
export const RENDER_VERSION = 3;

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
