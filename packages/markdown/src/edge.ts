import type { EntryFeatures, TocItem } from "@openrin/contracts";
import { Marked } from "marked";
import { transformCallouts } from "./callouts.ts";
import { highlightCodeEdge } from "./highlight.ts";
import { sanitizeRenderedHtml } from "./sanitize.ts";
import { type CompiledMarkdownResult, RENDER_VERSION } from "./types.ts";

const edgeMarked = new Marked({
  gfm: true,
  breaks: true,
});

edgeMarked.use({
  renderer: {
    code({ text, lang }) {
      const language = (lang || "").trim().toLowerCase();
      if (language === "mermaid") {
        const escaped = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
        return `<pre data-language="mermaid"><code>${escaped}</code></pre>\n`;
      }
      return `${highlightCodeEdge(text, language)}\n`;
    },
  },
});

function decodeBasicEntities(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ");
}

export function slugifyHeading(text: string): string {
  const normalized = text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return normalized || "section";
}

export function extractPlainText(html: string): string {
  const withoutCodeBlocks = html.replace(/<pre\b[^>]*>[\s\S]*?<\/pre>/gi, " ");
  const spacedBlocks = withoutCodeBlocks
    .replace(/<\/(?:p|div|h[1-6]|li|tr|td|th|blockquote|pre|section|article)>/gi, " ")
    .replace(/<(?:br|hr)\s*\/?>/gi, " ")
    .replace(/<[^>]+>/g, "");
  return decodeBasicEntities(spacedBlocks).replace(/\s+/g, " ").trim();
}

export function injectHeadingIdsAndExtractToc(html: string): {
  html: string;
  toc: TocItem[];
} {
  const toc: TocItem[] = [];
  const usedIds = new Map<string, number>();

  const updatedHtml = html.replace(
    /<h([1-6])([^>]*)>([\s\S]*?)<\/h\1>/gi,
    (_, levelStr: string, rawAttrs: string, innerHtml: string) => {
      const depth = Number.parseInt(levelStr, 10);
      const plain = extractPlainText(innerHtml);
      const existingIdMatch = rawAttrs.match(/\bid\s*=\s*"([^"]+)"/i);

      let id = existingIdMatch?.[1]?.trim() || slugifyHeading(plain);
      const count = usedIds.get(id) ?? 0;
      usedIds.set(id, count + 1);
      if (count > 0) {
        id = `${id}-${count + 1}`;
      }

      toc.push({ id, text: plain, depth });

      const attrsWithoutId = rawAttrs.replace(/\s*\bid\s*=\s*"[^"]*"/gi, "");
      return `<h${depth}${attrsWithoutId} id="${id}">${innerHtml}</h${depth}>`;
    },
  );

  return { html: updatedHtml, toc };
}

export function detectFeatures(markdown: string, html: string): EntryFeatures {
  return {
    hasCode: /<pre[\s>]/i.test(html) || /```/.test(markdown),
    hasMath:
      /class="[^"]*katex/i.test(html) ||
      /<math[\s>]/i.test(html) ||
      /\$\$[\s\S]+?\$\$/.test(markdown),
    hasMermaid: /data-language="mermaid"/i.test(html) || /```mermaid\b/i.test(markdown),
    hasImages: /<img[\s>]/i.test(html) || /!\[[^\]]*\]\([^)]+\)/.test(markdown),
  };
}

export interface MarkdownPluginHooks {
  beforeParse?: ReadonlyArray<(markdown: string) => string>;
  afterRender?: ReadonlyArray<(html: string, markdown: string) => string>;
}

export function renderMarkdownEdgeFallback(
  markdown: string,
  hooks?: MarkdownPluginHooks,
): CompiledMarkdownResult {
  let source = markdown || "";
  if (hooks?.beforeParse && hooks.beforeParse.length > 0) {
    for (const fn of hooks.beforeParse) {
      source = fn(source);
    }
  }
  const rawHtml = edgeMarked.parse(source, { async: false }) as string;
  let sanitized = sanitizeRenderedHtml(transformCallouts(rawHtml));
  if (hooks?.afterRender && hooks.afterRender.length > 0) {
    let transformed = sanitized;
    for (const fn of hooks.afterRender) {
      transformed = fn(transformed, source);
    }
    sanitized = sanitizeRenderedHtml(transformed);
  }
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

export { extractImagesFromMarkdown, joinMarkdownBlocks, splitMarkdownBlocks } from "./blocks.ts";
export { transformCallouts } from "./callouts.ts";
export { highlightCodeEdge } from "./highlight.ts";
export { sanitizeRenderedHtml } from "./sanitize.ts";
export { type CompiledMarkdownResult, RENDER_VERSION } from "./types.ts";
