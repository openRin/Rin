import { Marked } from "marked";
import { transformCallouts } from "./callouts.ts";
import {
  detectFeatures,
  extractPlainText,
  highlightCodeEdge,
  injectHeadingIdsAndExtractToc,
} from "./edge.ts";
import {
  escapeMathHtml,
  preprocessMathPlaceholders,
  restoreMathPlaceholdersAsRaw,
} from "./math.ts";
import { sanitizeRenderedHtml } from "./sanitize.ts";
import {
  type BrowserMarkdownOptions,
  type CompiledMarkdownResult,
  RENDER_VERSION,
} from "./types.ts";

interface CodeBlockSlot {
  id: string;
  lang: string;
  code: string;
}

export async function renderMarkdownBrowser(
  markdown: string,
  options: BrowserMarkdownOptions = {},
): Promise<CompiledMarkdownResult> {
  const { source, mathSlots } = options.renderMath
    ? preprocessMathPlaceholders(markdown || "")
    : { source: markdown || "", mathSlots: [] };
  const codeSlots: CodeBlockSlot[] = [];

  const marked = new Marked({
    gfm: true,
    breaks: true,
  });

  marked.use({
    renderer: {
      code({ text, lang }) {
        const language = (lang || "").trim().toLowerCase();
        const id = `RIN_CODE_SLOT_${codeSlots.length}`;
        codeSlots.push({ id, lang: language, code: text });
        return `<div data-rin-code="${id}"></div>\n`;
      },
    },
  });

  let rawHtml = (await marked.parse(source, { async: true })) as string;

  if (options.renderMath) {
    for (const slot of mathSlots) {
      let rendered: string;
      try {
        rendered = await options.renderMath(slot.expr, slot.displayMode);
      } catch {
        rendered = escapeMathHtml(slot.expr);
      }
      const marker = slot.displayMode
        ? `<div data-rin-math="${slot.id}"></div>`
        : `<span data-rin-math="${slot.id}"></span>`;
      rawHtml = rawHtml.replace(marker, () => rendered);
    }
  }

  for (const slot of codeSlots) {
    let replacement: string;
    if (slot.lang === "mermaid" && options.renderMermaid) {
      try {
        const svg = await options.renderMermaid(slot.code);
        replacement = `<div class="rin-mermaid" data-language="mermaid">${svg}</div>`;
      } catch {
        replacement = `<pre data-language="mermaid"><code>${escapeMathHtml(slot.code)}</code></pre>`;
      }
    } else if (options.highlightCode) {
      try {
        replacement = await options.highlightCode(slot.code, slot.lang || "text");
      } catch {
        replacement = highlightCodeEdge(slot.code, slot.lang || "text");
      }
    } else {
      replacement = highlightCodeEdge(slot.code, slot.lang || "text");
    }

    rawHtml = rawHtml.replace(`<div data-rin-code="${slot.id}"></div>`, () => replacement);
  }

  const sanitized = sanitizeRenderedHtml(transformCallouts(rawHtml));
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

export function renderMarkdownEdgeSync(markdown: string): CompiledMarkdownResult {
  const raw = markdown || "";
  const { source, mathSlots } = preprocessMathPlaceholders(raw);
  const marked = new Marked({ gfm: true, breaks: true });
  marked.use({
    renderer: {
      code({ text, lang }) {
        const language = (lang || "").trim().toLowerCase();
        if (language === "mermaid") {
          const escaped = escapeMathHtml(text);
          return `<pre data-language="mermaid"><code>${escaped}</code></pre>\n`;
        }
        return `${highlightCodeEdge(text, language)}\n`;
      },
    },
  });
  const rawHtml = restoreMathPlaceholdersAsRaw(
    marked.parse(source, { async: false }) as string,
    mathSlots,
  );
  const sanitized = sanitizeRenderedHtml(transformCallouts(rawHtml));
  const { html, toc } = injectHeadingIdsAndExtractToc(sanitized);
  return {
    renderedHtml: html,
    plainText: extractPlainText(html),
    toc,
    features: detectFeatures(raw, html),
    renderVersion: RENDER_VERSION,
    renderMode: "edge-fallback",
  };
}

export { extractPlainText } from "./edge.ts";
export { sanitizeRenderedHtml } from "./sanitize.ts";
export * from "./types.ts";
