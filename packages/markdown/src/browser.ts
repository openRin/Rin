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
    breaks: false,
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
      rawHtml = rawHtml.replace(marker, rendered);
    }
  } else {
    for (const slot of mathSlots) {
      const marker = slot.displayMode
        ? `<div data-rin-math="${slot.id}"></div>`
        : `<span data-rin-math="${slot.id}"></span>`;
      rawHtml = rawHtml.replace(marker, escapeHtml(slot.expr));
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
        replacement = `<pre data-language="${escapeHtml(slot.lang || "text")}"><code>${escapeHtml(slot.code)}</code></pre>`;
      }
    } else {
      replacement = `<pre data-language="${escapeHtml(slot.lang || "text")}"><code>${escapeHtml(slot.code)}</code></pre>`;
    }

    rawHtml = rawHtml.replace(`<div data-rin-code="${slot.id}"></div>`, replacement);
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

export { extractPlainText, sanitizeRenderedHtml } from "./edge.ts";
export * from "./types.ts";
