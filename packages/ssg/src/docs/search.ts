import { createHash } from "node:crypto";
import { withBase } from "../paths.ts";
import type { DocsSearchEntry, ResolvedDocPage } from "./types.ts";

function truncateExcerpt(text: string, maxLen = 180): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 3)}...`;
}

function sliceSectionExcerpt(bodyText: string, headingText: string): string {
  const cleanBody = bodyText.replace(/\s+/g, " ").trim();
  const cleanHeading = headingText.replace(/\s+/g, " ").trim();
  if (!cleanHeading) return truncateExcerpt(cleanBody, 120);

  const idx = cleanBody.toLowerCase().indexOf(cleanHeading.toLowerCase());
  if (idx === -1) return truncateExcerpt(cleanBody, 120);

  const afterHeading = cleanBody.slice(idx + cleanHeading.length).trim();
  return truncateExcerpt(afterHeading || cleanBody.slice(idx), 120);
}

export function buildSearchIndex(
  pages: ResolvedDocPage[],
  version: string,
  locale: string,
  base: string,
): { path: string; href: string; json: string } {
  const entries: DocsSearchEntry[] = [];

  for (const page of pages) {
    const bodyText = page.doc.compiled.plainText;
    if (!bodyText && page.doc.compiled.toc.length === 0) continue;

    entries.push({
      title: page.doc.title,
      url: page.href,
      excerpt: truncateExcerpt(bodyText || page.doc.description),
    });

    for (const heading of page.doc.compiled.toc) {
      if (heading.depth < 2 || heading.depth > 3) continue;
      entries.push({
        title: page.doc.title,
        section: heading.text,
        url: `${page.href}#${heading.id}`,
        excerpt: sliceSectionExcerpt(bodyText, heading.text),
      });
    }
  }

  const json = JSON.stringify(entries);
  const hash = createHash("sha256").update(json).digest("hex").slice(0, 8);
  const relPath = `assets/search.${version}.${locale}.${hash}.json`;
  return {
    path: relPath,
    href: withBase(base, relPath),
    json,
  };
}
