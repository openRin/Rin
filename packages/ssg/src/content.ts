import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import type { BrowserMarkdownOptions } from "@openrin/markdown";
import { renderMarkdownBrowser } from "@openrin/markdown/browser";
import { renderMarkdownEdgeFallback } from "@openrin/markdown/edge";
import { parseFrontmatter } from "./frontmatter.ts";
import { normalizeRoutePath, rewriteMarkdownLinks } from "./paths.ts";
import type { MarkdownDocument } from "./types.ts";

export interface LoadMarkdownOptions {
  routePrefix?: string;
  base?: string;
  cleanUrls?: boolean;
  markdown?: BrowserMarkdownOptions;
}

function collectMarkdownFiles(dir: string, relBase = ""): string[] {
  if (!existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = relBase ? posix.join(relBase, entry.name) : entry.name;
    if (entry.isDirectory()) {
      results.push(...collectMarkdownFiles(join(dir, entry.name), rel));
    } else if (/\.(md|mdx)$/i.test(entry.name)) {
      results.push(rel);
    }
  }
  return results.sort();
}

function relativeToSlug(relativePath: string): string {
  const noExt = relativePath.replace(/\.(md|mdx)$/i, "");
  if (noExt === "index") return "";
  if (noExt.endsWith("/index")) return noExt.slice(0, -"/index".length);
  return noExt;
}

function humanizeSlug(slug: string): string {
  const last = slug.split("/").pop() || "Home";
  return last.replace(/[-_]+/g, " ").replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function extractTitle(
  frontmatter: Record<string, unknown>,
  markdown: string,
  slug: string,
): string {
  if (typeof frontmatter.title === "string" && frontmatter.title.trim()) {
    return frontmatter.title.trim();
  }
  const h1Match = markdown.match(/^#\s+(.+?)(?:\s+#+)?\s*$/m);
  if (h1Match?.[1]) {
    return h1Match[1].replace(/`([^`]+)`/g, "$1").trim();
  }
  return humanizeSlug(slug);
}

function extractDescription(frontmatter: Record<string, unknown>, plainText: string): string {
  if (typeof frontmatter.description === "string" && frontmatter.description.trim()) {
    return frontmatter.description.trim();
  }
  const trimmed = plainText.trim();
  if (trimmed.length <= 160) return trimmed;
  return `${trimmed.slice(0, 157)}...`;
}

export async function loadMarkdownDirectory(
  dir: string,
  opts: LoadMarkdownOptions = {},
): Promise<MarkdownDocument[]> {
  const routePrefix = normalizeRoutePath(opts.routePrefix ?? "/");
  const base = opts.base ?? "/";
  const cleanUrls = opts.cleanUrls ?? true;
  const hasHooks = Boolean(
    opts.markdown?.highlightCode || opts.markdown?.renderMath || opts.markdown?.renderMermaid,
  );

  const files = collectMarkdownFiles(dir);
  const docs: MarkdownDocument[] = [];

  for (const relativePath of files) {
    const raw = readFileSync(join(dir, relativePath), "utf8");
    const { data, body } = parseFrontmatter(raw);
    const rewrittenBody = rewriteMarkdownLinks(body, {
      currentRelativePath: relativePath,
      routePrefix,
      base,
      cleanUrls,
    });

    const compiled = hasHooks
      ? await renderMarkdownBrowser(rewrittenBody, opts.markdown)
      : await renderMarkdownEdgeFallback(rewrittenBody);

    const slug = relativeToSlug(relativePath);
    const routePath =
      routePrefix === "/"
        ? slug
          ? `/${slug}`
          : "/"
        : slug
          ? `${routePrefix}/${slug}`
          : routePrefix;

    const order =
      typeof data.order === "number" && Number.isFinite(data.order) ? data.order : undefined;

    docs.push({
      relativePath,
      slug,
      routePath,
      title: extractTitle(data, body, slug),
      description: extractDescription(data, compiled.plainText),
      order,
      frontmatter: data,
      markdown: rewrittenBody,
      compiled,
    });
  }

  return docs;
}
