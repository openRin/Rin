import type { UpsertTranslationInput } from "@openrin/contracts";
import { findOne, prepDelete, prepInsert, type RinDatabase } from "@openrin/db";
import {
  detectFeatures,
  extractPlainText,
  injectHeadingIdsAndExtractToc,
  RENDER_VERSION,
  renderMarkdownEdgeFallback,
  sanitizeRenderedHtml,
} from "@openrin/markdown/edge";
import { slugify } from "../utils.ts";

export function compileRawHtmlFallback(contentMd: string, rawHtml: string) {
  const clean = sanitizeRenderedHtml(rawHtml);
  const { html, toc } = injectHeadingIdsAndExtractToc(clean);
  const plainText = extractPlainText(html);
  return {
    renderedHtml: html,
    toc,
    features: detectFeatures(contentMd, html),
    plainText,
    renderVersion: RENDER_VERSION,
    renderMode: "edge-fallback" as const,
  };
}

export function compileTranslation(tr: UpsertTranslationInput) {
  if (tr.renderedHtml && tr.renderedHtml.trim().length > 0) {
    const clean = sanitizeRenderedHtml(tr.renderedHtml);
    const { html, toc: extractedToc } = injectHeadingIdsAndExtractToc(clean);
    const plainText = extractPlainText(html);
    const toc = tr.toc && tr.toc.length > 0 ? tr.toc : extractedToc;
    const features = tr.features ?? detectFeatures(tr.contentMd, html);
    return {
      renderedHtml: html,
      toc,
      features,
      plainText,
      renderVersion: tr.renderVersion ?? RENDER_VERSION,
      renderMode: tr.renderMode ?? ("browser-full" as const),
    };
  }

  return renderMarkdownEdgeFallback(tr.contentMd);
}

export async function syncTagsForEntry(
  db: RinDatabase,
  entryId: number,
  rawTagSlugs: readonly string[],
  options: { replace?: boolean } = {},
) {
  if (options.replace !== false) {
    await db.batch([prepDelete(db, "entry_tags", { entry_id: entryId })]);
  }

  const uniqueNames = [...new Set(rawTagSlugs.map((t) => t.trim()).filter(Boolean))];
  const nowIso = new Date().toISOString();
  for (const name of uniqueNames) {
    const tagSlug = slugify(name, "tag");
    let tagRow = await findOne(db, "tags", { slug: tagSlug });
    if (!tagRow) {
      await db.batch([
        prepInsert(
          db,
          "tags",
          { slug: tagSlug, name, created_at: nowIso },
          { onConflict: "DO NOTHING" },
        ),
      ]);
      tagRow = await findOne(db, "tags", { slug: tagSlug });
    }
    if (tagRow) {
      await db.batch([
        prepInsert(
          db,
          "entry_tags",
          { entry_id: entryId, tag_id: tagRow.id, created_at: nowIso },
          { onConflict: "DO NOTHING" },
        ),
      ]);
    }
  }
}
