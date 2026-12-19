import type { UpsertTranslationInput } from "@openrin/blog-core/contracts";
import type { EntryFeatures, SupportedLocale, TocItem } from "@openrin/contracts";
import { prepareCacheEpochBumpStatement } from "@openrin/core";
import type { RinDatabase } from "@openrin/db";
import {
  detectFeatures,
  extractPlainText,
  injectHeadingIdsAndExtractToc,
  type MarkdownPluginHooks,
  RENDER_VERSION,
  renderMarkdownEdgeFallback,
  sanitizeRenderedHtml,
} from "@openrin/markdown/edge";

async function compileTranslation(tr: UpsertTranslationInput, markdownHooks?: MarkdownPluginHooks) {
  if (tr.renderedHtml && tr.renderedHtml.trim().length > 0) {
    const clean = await sanitizeRenderedHtml(tr.renderedHtml, { allowStyleBlocks: true });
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
      renderMode: tr.renderMode ?? ("edge-fallback" as const),
    };
  }

  return renderMarkdownEdgeFallback(tr.contentMd, { ...markdownHooks, allowStyleBlocks: true });
}

export {
  COMPILE_TRANSLATION_TASK,
  MAX_INLINE_QUEUE_HTML_BYTES,
} from "./translation-compile-constants.ts";

export interface CompileTranslationTaskData {
  entryId: number;
  locale: string;
  renderedHtml?: string;
  toc?: TocItem[];
  features?: EntryFeatures;
  renderVersion?: number;
  renderMode?: "browser-full" | "edge-fallback";
}

export async function compileEntryTranslationTask(
  db: RinDatabase,
  data: Record<string, unknown>,
  markdownHooks?: MarkdownPluginHooks,
): Promise<boolean> {
  const entryId = Number(data.entryId);
  const locale = typeof data.locale === "string" ? data.locale.trim() : "";
  if (!Number.isInteger(entryId) || entryId < 1 || !locale) {
    return false;
  }

  const useStoredHtml = data.useStoredHtml === true;
  const row = (await db
    .prepare(
      useStoredHtml
        ? "SELECT id, title, summary, content_md, rendered_html FROM entry_translations WHERE entry_id = ? AND locale = ? LIMIT 1"
        : "SELECT id, title, summary, content_md FROM entry_translations WHERE entry_id = ? AND locale = ? LIMIT 1",
    )
    .bind(entryId, locale)
    .first()) as {
    id: number;
    title: string;
    summary: string;
    content_md: string;
    rendered_html?: string;
  } | null;

  if (!row) {
    return false;
  }

  const renderedHtml =
    typeof data.renderedHtml === "string"
      ? data.renderedHtml
      : useStoredHtml && typeof row.rendered_html === "string" && row.rendered_html.trim()
        ? row.rendered_html
        : undefined;
  const compiled = await compileTranslation(
    {
      locale: locale as SupportedLocale,
      title: row.title,
      summary: row.summary,
      contentMd: row.content_md,
      ...(renderedHtml ? { renderedHtml } : {}),
      ...(Array.isArray(data.toc) ? { toc: data.toc as TocItem[] } : {}),
      ...(data.features && typeof data.features === "object"
        ? { features: data.features as EntryFeatures }
        : {}),
      ...(typeof data.renderVersion === "number" ? { renderVersion: data.renderVersion } : {}),
      ...(data.renderMode === "browser-full" || data.renderMode === "edge-fallback"
        ? { renderMode: data.renderMode }
        : {}),
    },
    markdownHooks,
  );

  const nowIso = new Date().toISOString();
  await db.batch([
    db
      .prepare(
        "UPDATE entry_translations SET rendered_html = ?, toc_json = ?, features_json = ?, render_version = ?, render_mode = ?, plain_text = ?, updated_at = ? WHERE entry_id = ? AND locale = ?",
      )
      .bind(
        compiled.renderedHtml,
        JSON.stringify(compiled.toc),
        JSON.stringify(compiled.features),
        compiled.renderVersion,
        compiled.renderMode,
        compiled.plainText,
        nowIso,
        entryId,
        locale,
      ),
    prepareCacheEpochBumpStatement(db, nowIso),
  ]);

  if (compiled.plainText) {
    try {
      const ftsRes = await db
        .prepare("UPDATE entries_fts SET plain_text = ? WHERE rowid = ?")
        .bind(compiled.plainText, row.id)
        .run();
      if ((ftsRes.meta?.changes ?? 0) === 0) {
        await db
          .prepare("UPDATE entries_fts SET plain_text = ? WHERE entry_id = ? AND locale = ?")
          .bind(compiled.plainText, entryId, locale)
          .run();
      }
    } catch {
      // Best-effort FTS sync; ignore missing FTS table in minimal schemas.
    }
  }

  return true;
}
