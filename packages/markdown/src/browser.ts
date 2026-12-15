import { Marked } from "marked";
import {
  detectFeatures,
  extractPlainText,
  injectHeadingIdsAndExtractToc,
  sanitizeRenderedHtml,
} from "./edge.ts";
import {
  type BrowserMarkdownOptions,
  type CompiledMarkdownResult,
  RENDER_VERSION,
} from "./types.ts";

export async function renderMarkdownBrowser(
  markdown: string,
  options: BrowserMarkdownOptions = {},
): Promise<CompiledMarkdownResult> {
  const marked = new Marked({
    gfm: true,
    breaks: false,
  });

  if (options.highlightCode || options.renderMermaid) {
    marked.use({
      async: true,
      renderer: {
        code({ text, lang }) {
          const language = (lang || "").trim().toLowerCase();
          if (language === "mermaid" && options.renderMermaid) {
            return `<div class="rin-mermaid" data-language="mermaid">${text}</div>`;
          }
          const escaped = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
          return `<pre data-language="${language || "text"}"><code>${escaped}</code></pre>`;
        },
      },
    });
  }

  let rawHtml = await marked.parse(markdown || "", { async: true });

  if (options.renderMermaid) {
    const mermaidBlockRe = /<div class="rin-mermaid" data-language="mermaid">([\s\S]*?)<\/div>/g;
    const matches = [...rawHtml.matchAll(mermaidBlockRe)];
    for (const m of matches) {
      const diagram = m[1] ?? "";
      const rendered = await options.renderMermaid(diagram);
      rawHtml = rawHtml.replace(m[0], `<div class="rin-mermaid">${rendered}</div>`);
    }
  }

  const sanitized = sanitizeRenderedHtml(rawHtml);
  const { html, toc } = injectHeadingIdsAndExtractToc(sanitized);

  return {
    renderedHtml: html,
    plainText: extractPlainText(html),
    toc,
    features: detectFeatures(markdown, html),
    renderVersion: RENDER_VERSION,
    renderMode: "browser-full",
  };
}

export { extractPlainText, extractToc, sanitizeRenderedHtml } from "./edge.ts";
export * from "./types.ts";
