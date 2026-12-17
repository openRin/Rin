import { Marked } from "marked";
import { transformCallouts } from "./callouts.ts";
import {
  detectFeatures,
  extractPlainText,
  highlightCodeEdge,
  injectHeadingIdsAndExtractToc,
} from "./edge.ts";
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

interface MathSlot {
  id: string;
  expr: string;
  displayMode: boolean;
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function preprocessMath(
  markdown: string,
  hasMathHook: boolean,
): { source: string; mathSlots: MathSlot[] } {
  if (!hasMathHook) {
    return { source: markdown, mathSlots: [] };
  }

  // Temporarily mask fenced and inline code so $ inside code is never parsed as math
  const protectedCode: string[] = [];
  let working = markdown.replace(/```[\s\S]*?```|`[^`\n]+`/g, (match) => {
    const idx = protectedCode.length;
    protectedCode.push(match);
    return `@@RIN_PROTECTED_CODE_${idx}@@`;
  });

  const mathSlots: MathSlot[] = [];

  working = working.replace(/\$\$([\s\S]+?)\$\$/g, (_, expr: string) => {
    const id = `RIN_MATH_SLOT_${mathSlots.length}`;
    mathSlots.push({ id, expr: expr.trim(), displayMode: true });
    return `\n<div data-rin-math="${id}"></div>\n`;
  });

  working = working.replace(
    /(^|[^\\$])\$([^\s$](?:[^$\n]*?[^\s$])?)\$/g,
    (_, prefix: string, expr: string) => {
      const id = `RIN_MATH_SLOT_${mathSlots.length}`;
      mathSlots.push({ id, expr: expr.trim(), displayMode: false });
      return `${prefix}<span data-rin-math="${id}"></span>`;
    },
  );

  working = working.replace(/@@RIN_PROTECTED_CODE_(\d+)@@/g, (_, idxStr: string) => {
    const idx = Number.parseInt(idxStr, 10);
    return protectedCode[idx] ?? "";
  });

  return { source: working, mathSlots };
}

export async function renderMarkdownBrowser(
  markdown: string,
  options: BrowserMarkdownOptions = {},
): Promise<CompiledMarkdownResult> {
  const { source, mathSlots } = preprocessMath(markdown || "", Boolean(options.renderMath));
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
        rendered = escapeHtml(slot.expr);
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
        replacement = `<pre data-language="mermaid"><code>${escapeHtml(slot.code)}</code></pre>`;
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
  const source = markdown || "";
  const marked = new Marked({ gfm: true, breaks: true });
  marked.use({
    renderer: {
      code({ text, lang }) {
        const language = (lang || "").trim().toLowerCase();
        if (language === "mermaid") {
          const escaped = escapeHtml(text);
          return `<pre data-language="mermaid"><code>${escaped}</code></pre>\n`;
        }
        return `${highlightCodeEdge(text, language)}\n`;
      },
    },
  });
  const rawHtml = marked.parse(source, { async: false }) as string;
  const sanitized = sanitizeRenderedHtml(transformCallouts(rawHtml));
  const { html, toc } = injectHeadingIdsAndExtractToc(sanitized);
  return {
    renderedHtml: html,
    plainText: extractPlainText(html),
    toc,
    features: detectFeatures(source, html),
    renderVersion: RENDER_VERSION,
    renderMode: "edge-fallback",
  };
}

export { extractPlainText } from "./edge.ts";
export { sanitizeRenderedHtml } from "./sanitize.ts";
export * from "./types.ts";
