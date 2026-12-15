import type { EntryFeatures, RenderMode, TocItem } from "@rin/contracts";

export const RENDER_VERSION = 1;

export interface CompiledMarkdownResult {
  renderedHtml: string;
  plainText: string;
  toc: TocItem[];
  features: EntryFeatures;
  renderVersion: number;
  renderMode: RenderMode;
}

export interface BrowserMarkdownOptions {
  /** Hook for Shiki/highlighter integration in Phase 3 */
  highlightCode?: (code: string, lang: string) => Promise<string> | string;
  /** Hook for KaTeX math pre-rendering in Phase 3 */
  renderMath?: (expression: string, displayMode: boolean) => Promise<string> | string;
  /** Hook for Mermaid SVG pre-rendering in Phase 3 */
  renderMermaid?: (diagram: string) => Promise<string> | string;
}
