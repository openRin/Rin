import type { UpsertTranslationInput } from "@openrin/contracts";
import { prepDelete, type RinDatabase } from "@openrin/db";
import {
  detectFeatures,
  extractPlainText,
  injectHeadingIdsAndExtractToc,
  type MarkdownPluginHooks,
  RENDER_VERSION,
  renderMarkdownEdgeFallback,
  sanitizeRenderedHtml,
} from "@openrin/markdown/edge";
import { slugify } from "../utils.ts";

export async function compileRawHtmlFallback(contentMd: string, rawHtml: string) {
  const clean = await sanitizeRenderedHtml(rawHtml);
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

export async function compileTranslation(
  tr: UpsertTranslationInput,
  markdownHooks?: MarkdownPluginHooks,
) {
  if (tr.renderedHtml && tr.renderedHtml.trim().length > 0) {
    const clean = await sanitizeRenderedHtml(tr.renderedHtml);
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

  return renderMarkdownEdgeFallback(tr.contentMd, markdownHooks);
}

export function prepareSyncTagsStatements(
  db: RinDatabase,
  entryId: number,
  rawTagSlugs: readonly string[],
  options: { replace?: boolean; nowIso?: string } = {},
): D1PreparedStatement[] {
  const stmts: D1PreparedStatement[] = [];
  if (options.replace !== false) {
    stmts.push(prepDelete(db, "entry_tags", { entry_id: entryId }));
  }

  const bySlug = new Map<string, string>();
  for (const raw of rawTagSlugs) {
    const name = raw.trim();
    if (!name) continue;
    const tagSlug = slugify(name, "tag");
    if (!bySlug.has(tagSlug)) {
      bySlug.set(tagSlug, name);
    }
  }

  if (bySlug.size === 0) {
    return stmts;
  }

  const nowIso = options.nowIso ?? new Date().toISOString();
  for (const [tagSlug, name] of bySlug.entries()) {
    stmts.push(
      db
        .prepare(
          "INSERT INTO tags (slug, name, created_at) VALUES (?, ?, ?) ON CONFLICT(slug) DO NOTHING",
        )
        .bind(tagSlug, name, nowIso),
    );
    stmts.push(
      db
        .prepare(
          "INSERT OR IGNORE INTO entry_tags (entry_id, tag_id, created_at) SELECT ?, id, ? FROM tags WHERE slug = ?",
        )
        .bind(entryId, nowIso, tagSlug),
    );
  }
  return stmts;
}

export async function syncTagsForEntry(
  db: RinDatabase,
  entryId: number,
  rawTagSlugs: readonly string[],
  options: { replace?: boolean } = {},
) {
  const stmts = prepareSyncTagsStatements(db, entryId, rawTagSlugs, options);
  if (stmts.length === 0) return;
  await db.batch(stmts);
}
