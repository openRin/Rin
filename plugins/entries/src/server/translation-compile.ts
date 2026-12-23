import { isMissingAllowRawHtmlColumnError } from "@openrin/blog-core";
import type { UpsertTranslationInput } from "@openrin/blog-core/contracts";
import type { EntryPlainTextRow } from "@openrin/blog-core/events";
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
import { compileRawHtmlEntry } from "./raw-html-compile.ts";
import { computeContentHash } from "./translation-compile-constants.ts";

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
  contentHash?: string;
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
  onPlainTextUpdated?: (rows: readonly EntryPlainTextRow[]) => void | Promise<void>,
): Promise<boolean> {
  const entryId = Number(data.entryId);
  const locale = typeof data.locale === "string" ? data.locale.trim() : "";
  if (!Number.isInteger(entryId) || entryId < 1 || !locale) {
    return false;
  }

  const useStoredHtml = data.useStoredHtml === true;
  const selectRow = (includeAllowRawHtml: boolean) => {
    const rawHtmlCol = includeAllowRawHtml ? ", e.allow_raw_html AS allow_raw_html" : "";
    const renderedCol = useStoredHtml ? ", t.rendered_html" : "";
    return db
      .prepare(
        `SELECT t.id, t.title, t.summary, t.content_md${renderedCol}, t.render_version, e.status AS entry_status${rawHtmlCol} FROM entry_translations t INNER JOIN entries e ON e.id = t.entry_id WHERE t.entry_id = ? AND t.locale = ? LIMIT 1`,
      )
      .bind(entryId, locale)
      .first();
  };
  let row: {
    id: number;
    title: string;
    summary: string;
    content_md: string;
    rendered_html?: string;
    render_version?: number;
    entry_status?: string;
    allow_raw_html?: number;
  } | null;
  try {
    row = (await selectRow(true)) as typeof row;
  } catch (err) {
    if (!isMissingAllowRawHtmlColumnError(err)) throw err;
    row = (await selectRow(false)) as typeof row;
  }

  if (!row) {
    return false;
  }

  const expectedContentHash =
    typeof data.contentHash === "string" && data.contentHash.trim()
      ? data.contentHash.trim()
      : undefined;
  const targetVersion =
    typeof data.renderVersion === "number" ? data.renderVersion : RENDER_VERSION;
  if (expectedContentHash) {
    const currentHash = await computeContentHash(row.content_md);
    if (currentHash !== expectedContentHash) {
      return false;
    }
    const currentVersion = Number(row.render_version ?? 0);
    if (currentVersion > 0 && currentVersion >= targetVersion) {
      return false;
    }
  }

  const allowRawHtml = Boolean(row.allow_raw_html);
  const renderedHtml = allowRawHtml
    ? undefined
    : typeof data.renderedHtml === "string"
      ? data.renderedHtml
      : useStoredHtml && typeof row.rendered_html === "string" && row.rendered_html.trim()
        ? row.rendered_html
        : undefined;
  const compiled = allowRawHtml
    ? compileRawHtmlEntry(row.content_md)
    : await compileTranslation(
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
  const isPublished = row.entry_status === "published";
  const updateRes = expectedContentHash
    ? await db
        .prepare(
          "UPDATE entry_translations SET rendered_html = ?, toc_json = ?, features_json = ?, render_version = ?, render_mode = ?, plain_text = ?, updated_at = ? WHERE entry_id = ? AND locale = ? AND content_md = ?",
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
          row.content_md,
        )
        .run()
    : await db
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
        )
        .run();

  if (expectedContentHash && (updateRes.meta?.changes ?? 0) === 0) {
    return false;
  }

  if (isPublished) {
    await prepareCacheEpochBumpStatement(db, nowIso).run();
    if (compiled.plainText && onPlainTextUpdated) {
      await onPlainTextUpdated([
        {
          translationId: row.id,
          entryId,
          locale,
          plainText: compiled.plainText,
        },
      ]);
    }
  }

  return true;
}
