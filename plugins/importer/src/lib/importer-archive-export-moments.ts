import { Buffer } from "node:buffer";
import { isMissingTableError } from "@openrin/core";
import type { TableRow } from "@openrin/db";
import type { ServerEnv } from "@openrin/server";
import { resolveImageMimeAndExt } from "@openrin/server/image-mime";
import type { StoredStorageConfig } from "@openrin/server/settings-store";
import {
  buildMomentMarkdownFile,
  extractImageUrlsFromText,
  extractInlineDataImagesToRelative,
  type RinArchiveStreamWriter,
} from "./archive.ts";
import {
  type ExportMediaAsset,
  fetchImagesConcurrently,
  rewriteExportUrls,
} from "./importer-archive-export-media.ts";

export async function exportArchiveMoments(params: {
  db: import("@openrin/db").RinDatabase;
  env: ServerEnv["Bindings"];
  exportS3Cfg: StoredStorageConfig;
  mediaByUrl: ReadonlyMap<string, ExportMediaAsset>;
  failedUrls: Set<string>;
  writer: RinArchiveStreamWriter;
}): Promise<void> {
  const { db, env, exportS3Cfg, mediaByUrl, failedUrls, writer } = params;
  let momentGlobalIdx = 0;
  let lastMomentId = 0;
  while (true) {
    let momentChunkRes: D1Result<
      Pick<
        TableRow<"moments">,
        | "id"
        | "author_id"
        | "content_md"
        | "media_json"
        | "translations_json"
        | "created_at"
        | "updated_at"
      >
    >;
    try {
      momentChunkRes = await db
        .prepare(
          "SELECT id, author_id, content_md, media_json, translations_json, created_at, updated_at FROM moments WHERE id > ? ORDER BY id ASC LIMIT 100",
        )
        .bind(lastMomentId)
        .all();
    } catch (err) {
      if (isMissingTableError(err)) return;
      throw err;
    }
    const momentChunk = momentChunkRes.results ?? [];
    for (const m of momentChunk) {
      const mIdx = momentGlobalIdx++;
      const dir = `moments/${String(m.id ?? mIdx + 1).padStart(4, "0")}`;
      let fileIdx = 0;
      const inlineDedupe = new Map<string, string>();
      const localUrlMap = new Map<string, string>();
      const pendingUrls = new Set<string>();

      const allocInline = (
        _mimeType: string,
        ext: string,
        _bytes: Uint8Array,
        dedupeKey: string,
      ) => {
        const existing = inlineDedupe.get(dedupeKey);
        if (existing) return existing;
        fileIdx += 1;
        const filename = `${String(fileIdx).padStart(4, "0")}.${ext}`;
        const rel = `./${filename}`;
        inlineDedupe.set(dedupeKey, rel);
        return rel;
      };

      const cleanedContent = extractInlineDataImagesToRelative(m.content_md, allocInline);
      for (const u of extractImageUrlsFromText(cleanedContent)) pendingUrls.add(u);

      let mediaUrls: string[] = [];
      try {
        mediaUrls = JSON.parse(m.media_json) as string[];
      } catch {
        mediaUrls = [];
      }
      for (const u of mediaUrls) pendingUrls.add(u);

      const cleanedTranslations: Array<{ locale: string; contentMd: string }> = [];
      try {
        const parsed = JSON.parse(m.translations_json) as Record<string, { contentMd?: string }>;
        if (parsed && typeof parsed === "object") {
          for (const [loc, val] of Object.entries(parsed)) {
            if (val?.contentMd) {
              const md = extractInlineDataImagesToRelative(val.contentMd, allocInline);
              cleanedTranslations.push({ locale: loc, contentMd: md });
              for (const u of extractImageUrlsFromText(md)) pendingUrls.add(u);
            }
          }
        }
      } catch {
        // Ignore malformed translations JSON
      }

      await fetchImagesConcurrently(
        [...pendingUrls],
        env,
        exportS3Cfg,
        mediaByUrl,
        failedUrls,
        async ({ url, bytes, mimeType }) => {
          const resolved = resolveImageMimeAndExt(bytes, mimeType, url);
          fileIdx += 1;
          const filename = `${String(fileIdx).padStart(4, "0")}.${resolved.ext}`;
          localUrlMap.set(url, `./${filename}`);
          await writer.writeImage(`${dir}/${filename}`, resolved.mimeType, bytes);
        },
      );

      const rewrittenMedia = mediaUrls.map((u) => rewriteExportUrls(u, localUrlMap));
      const primaryMd = buildMomentMarkdownFile(
        {
          id: m.id,
          media: rewrittenMedia,
          createdAt: m.created_at,
          updatedAt: m.updated_at,
        },
        rewriteExportUrls(cleanedContent, localUrlMap),
      );
      await writer.writeDeflate(`${dir}/index.md`, Buffer.from(primaryMd, "utf8"));

      for (const tr of cleanedTranslations) {
        const trMd = buildMomentMarkdownFile(
          { id: m.id, locale: tr.locale },
          rewriteExportUrls(tr.contentMd, localUrlMap),
        );
        await writer.writeDeflate(`${dir}/index.${tr.locale}.md`, Buffer.from(trMd, "utf8"));
      }
    }
    if (momentChunk.length < 100) break;
    lastMomentId = momentChunk[momentChunk.length - 1]!.id;
  }
}
