import type { EntryFeatures, TocItem } from "@openrin/contracts";
import { Marked } from "marked";
import { transformCallouts } from "./callouts.ts";
import { highlightCodeEdge } from "./highlight.ts";
import { preprocessMathPlaceholders, restoreMathPlaceholdersAsRaw } from "./math.ts";
import { sanitizeRenderedHtmlRewriter } from "./sanitize-rewriter.ts";
import { type CompiledMarkdownResult, RENDER_VERSION } from "./types.ts";

let edgeMarkedInstance: Marked | null = null;
function getEdgeMarked(): Marked {
  if (!edgeMarkedInstance) {
    edgeMarkedInstance = new Marked({
      gfm: true,
      breaks: true,
    });
    edgeMarkedInstance.use({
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
  }
  return edgeMarkedInstance;
}

function decodeBasicEntities(text: string): string {
  if (text.indexOf("&") === -1) {
    return text;
  }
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

function stripPreBlocks(html: string): string {
  if (!/<pre\b/i.test(html)) {
    return html;
  }
  const lower = html.toLowerCase();
  const out: string[] = [];
  let pos = 0;

  while (pos < html.length) {
    const openIdx = lower.indexOf("<pre", pos);
    if (openIdx === -1) {
      out.push(html.slice(pos));
      break;
    }
    const nextChar = openIdx + 4 < lower.length ? lower.charCodeAt(openIdx + 4) : 62;
    const isBoundary =
      nextChar <= 32 || nextChar === 62 || nextChar === 47 || openIdx + 4 === lower.length;
    if (!isBoundary) {
      out.push(html.slice(pos, openIdx + 4));
      pos = openIdx + 4;
      continue;
    }
    out.push(html.slice(pos, openIdx), " ");
    const closeIdx = lower.indexOf("</pre", openIdx + 4);
    if (closeIdx === -1) {
      pos = html.length;
      break;
    }
    const closeGt = lower.indexOf(">", closeIdx + 5);
    pos = closeGt === -1 ? html.length : closeGt + 1;
  }

  return out.join("");
}

export function extractPlainText(html: string): string {
  const withoutCodeBlocks = stripPreBlocks(html);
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
  if (!/<h[1-6]\b/i.test(html)) {
    return { html, toc: [] };
  }
  const toc: TocItem[] = [];
  const usedIds = new Map<string, number>();

  const updatedHtml = html.replace(
    /<h([1-6])([^>]*)>([\s\S]*?)<\/h\1>/gi,
    (_, levelStr: string, rawAttrs: string, innerHtml: string) => {
      const depth = Number.parseInt(levelStr, 10);
      const plain = extractPlainText(innerHtml);
      const existingIdMatch = rawAttrs.match(/\bid\s*=\s*"([^"]+)"/i);

      const baseId = existingIdMatch?.[1]?.trim() || slugifyHeading(plain);
      let id = baseId;
      let nextSuffix = (usedIds.get(baseId) ?? 0) + 1;
      while (usedIds.has(id)) {
        nextSuffix = Math.max(2, nextSuffix);
        id = `${baseId}-${nextSuffix}`;
        nextSuffix += 1;
      }
      usedIds.set(baseId, nextSuffix - 1);
      usedIds.set(id, 1);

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
      /data-rin-math=/i.test(html) ||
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

export async function renderMarkdownEdgeFallback(
  markdown: string,
  hooks?: MarkdownPluginHooks,
): Promise<CompiledMarkdownResult> {
  let source = markdown || "";
  if (hooks?.beforeParse && hooks.beforeParse.length > 0) {
    for (const fn of hooks.beforeParse) {
      source = fn(source);
    }
  }
  const { source: preparedSource, mathSlots } = preprocessMathPlaceholders(source);
  const parsedHtml = restoreMathPlaceholdersAsRaw(
    getEdgeMarked().parse(preparedSource, { async: false }) as string,
    mathSlots,
  );
  let htmlCandidate = transformCallouts(parsedHtml);
  if (hooks?.afterRender && hooks.afterRender.length > 0) {
    for (const fn of hooks.afterRender) {
      htmlCandidate = fn(htmlCandidate, source);
    }
  }
  const sanitized = await sanitizeRenderedHtmlRewriter(htmlCandidate);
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
export { sanitizeRenderedHtmlRewriter as sanitizeRenderedHtml } from "./sanitize-rewriter.ts";
export { type CompiledMarkdownResult, RENDER_VERSION } from "./types.ts";
