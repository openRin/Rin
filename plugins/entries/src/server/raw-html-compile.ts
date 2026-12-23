import type { EntryFeatures, TocItem } from "@openrin/contracts";
import {
  detectFeatures,
  extractPlainText,
  injectHeadingIdsAndExtractToc,
  RENDER_VERSION,
  renderMarkdownRaw,
} from "@openrin/markdown/edge";

const HTML_START_RE = /^<(?:!doctype\b|!--|[a-z][a-z0-9-]*[\s>/])/i;
const FULL_DOC_START_RE = /^(?:<!doctype\b|<html\b)/i;
const SCRIPT_OR_STYLE_RE = /<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;

function preserveScriptsAndStyles(html: string): {
  placeholderHtml: string;
  restore: (input: string) => string;
} {
  const preserved: string[] = [];
  const placeholderHtml = html.replace(SCRIPT_OR_STYLE_RE, (match) => {
    const idx = preserved.push(match) - 1;
    return `<!--RIN_RAW_PRESERVE_${idx}-->`;
  });
  return {
    placeholderHtml,
    restore: (input: string) =>
      preserved.length === 0
        ? input
        : input.replace(
            /<!--RIN_RAW_PRESERVE_(\d+)-->/g,
            (_, idx: string) => preserved[Number(idx)] ?? "",
          ),
  };
}

function unwrapHtmlDocumentShell(html: string): string {
  const { placeholderHtml, restore } = preserveScriptsAndStyles(html);
  const unwrapped = placeholderHtml
    .replace(/<!doctype\b[^>]*>/gi, "")
    .replace(/<\/?(?:html|head|body)\b[^>]*>/gi, "")
    .replace(/<title\b[^>]*>[\s\S]*?<\/title\s*>/gi, "")
    .replace(/<meta\b[^>]*\/?>/gi, "")
    .trim();
  return restore(unwrapped);
}

export function renderEntryRawHtml(content: string): string {
  const trimmed = content.trim();
  if (!trimmed) return "";
  if (HTML_START_RE.test(trimmed)) {
    return FULL_DOC_START_RE.test(trimmed) ? unwrapHtmlDocumentShell(content) : content;
  }
  return renderMarkdownRaw(content);
}

export function stripScriptAndStyleBlocks(html: string): string {
  return html.replace(SCRIPT_OR_STYLE_RE, " ");
}

function injectHeadingIdsPreservingScriptsAndStyles(html: string): {
  html: string;
  toc: TocItem[];
} {
  const { placeholderHtml, restore } = preserveScriptsAndStyles(html);
  const { html: withIds, toc } = injectHeadingIdsAndExtractToc(placeholderHtml);
  return { html: restore(withIds), toc };
}

export function compileRawHtmlEntry(contentMd: string): {
  renderedHtml: string;
  toc: TocItem[];
  features: EntryFeatures;
  plainText: string;
  renderVersion: number;
  renderMode: "edge-fallback";
} {
  const rawHtml = renderEntryRawHtml(contentMd);
  const { html, toc } = injectHeadingIdsPreservingScriptsAndStyles(rawHtml);
  const safeProbeHtml = stripScriptAndStyleBlocks(rawHtml);
  return {
    renderedHtml: html,
    toc,
    features: detectFeatures(contentMd, safeProbeHtml),
    plainText: extractPlainText(safeProbeHtml),
    renderVersion: RENDER_VERSION,
    renderMode: "edge-fallback",
  };
}
