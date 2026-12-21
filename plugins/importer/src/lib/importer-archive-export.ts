import { Buffer } from "node:buffer";
import type { EntryStatus, EntryType } from "@openrin/blog-core/contracts";
import { isMissingTableError, SETTING_KEYS } from "@openrin/core";
import { batchStatements, chunkArray, type RinDatabase, type TableRow } from "@openrin/db";
import type { ServerEnv } from "@openrin/server";
import { resolveImageMimeAndExt } from "@openrin/server/image-mime";
import { DEFAULT_STORAGE_S3, type StoredStorageConfig } from "@openrin/server/settings-store";
import { safeJsonParse } from "@openrin/server/utils";
import {
  buildFeedMarkdownFile,
  createRinArchiveZipStream,
  extractImageUrlsFromText,
  extractInlineDataImagesToRelative,
  type RinArchiveComment,
} from "./archive.ts";
import { allocateUniqueFolderName } from "./archive-yaml.ts";
import {
  type ExportMediaAsset,
  fetchImagesConcurrently,
  rewriteExportUrls,
} from "./importer-archive-export-media.ts";
import { exportArchiveMoments } from "./importer-archive-export-moments.ts";

async function queryOptionalRows<T>(db: RinDatabase, query: string): Promise<T[]> {
  try {
    return ((await db.prepare(query).all<T>()).results ?? []) as T[];
  } catch (err) {
    if (isMissingTableError(err)) return [];
    throw err;
  }
}

export async function exportRinArchiveStream(
  db: RinDatabase,
  env: ServerEnv["Bindings"],
): Promise<ReadableStream<Uint8Array>> {
  let entryRows: TableRow<"entries">[] = [];
  let tagJoinRows: Array<{ entry_id: number; name: string }> = [];
  let commentRows: TableRow<"comments">[] = [];
  let friendRows: TableRow<"friends">[] = [];
  let userRows: Array<{ id: number; username: string; display_name: string }> = [];
  let mediaRows: ExportMediaAsset[] = [];
  let rawS3Json: string | undefined;

  try {
    const [eR, tR, cR, fR, uR, mR, sR] = await db.batch([
      db.prepare("SELECT * FROM entries ORDER BY id ASC"),
      db.prepare(
        "SELECT et.entry_id, t.name FROM entry_tags et INNER JOIN tags t ON et.tag_id = t.id",
      ),
      db.prepare("SELECT * FROM comments ORDER BY id ASC"),
      db.prepare("SELECT * FROM friends ORDER BY sort_order ASC, id ASC"),
      db.prepare("SELECT id, username, display_name FROM users"),
      db.prepare("SELECT id, key, url, mime_type, storage_backend FROM media_assets"),
      db
        .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
        .bind(SETTING_KEYS.STORAGE_S3),
    ]);
    entryRows = (eR?.results ?? []) as TableRow<"entries">[];
    tagJoinRows = (tR?.results ?? []) as Array<{ entry_id: number; name: string }>;
    commentRows = (cR?.results ?? []) as TableRow<"comments">[];
    friendRows = (fR?.results ?? []) as TableRow<"friends">[];
    userRows = (uR?.results ?? []) as Array<{ id: number; username: string; display_name: string }>;
    mediaRows = (mR?.results ?? []) as ExportMediaAsset[];
    rawS3Json = (sR?.results?.[0] as { value_json?: string } | undefined)?.value_json;
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
    const [uR, sR] = await db.batch([
      db.prepare("SELECT id, username, display_name FROM users"),
      db
        .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
        .bind(SETTING_KEYS.STORAGE_S3),
    ]);
    userRows = (uR?.results ?? []) as Array<{ id: number; username: string; display_name: string }>;
    rawS3Json = (sR?.results?.[0] as { value_json?: string } | undefined)?.value_json;
    [entryRows, tagJoinRows, commentRows, friendRows, mediaRows] = await Promise.all([
      queryOptionalRows<TableRow<"entries">>(db, "SELECT * FROM entries ORDER BY id ASC"),
      queryOptionalRows<{ entry_id: number; name: string }>(
        db,
        "SELECT et.entry_id, t.name FROM entry_tags et INNER JOIN tags t ON et.tag_id = t.id",
      ),
      queryOptionalRows<TableRow<"comments">>(db, "SELECT * FROM comments ORDER BY id ASC"),
      queryOptionalRows<TableRow<"friends">>(
        db,
        "SELECT * FROM friends ORDER BY sort_order ASC, id ASC",
      ),
      queryOptionalRows<ExportMediaAsset>(
        db,
        "SELECT id, key, url, mime_type, storage_backend FROM media_assets",
      ),
    ]);
  }

  const userById = new Map(userRows.map((u) => [u.id, u]));
  const entrySlugById = new Map(entryRows.map((e) => [e.id, e.slug]));
  const tagsByEntry = new Map<number, string[]>();
  for (const row of tagJoinRows) {
    const list = tagsByEntry.get(row.entry_id) ?? [];
    list.push(row.name);
    tagsByEntry.set(row.entry_id, list);
  }

  const mediaByUrl = new Map(mediaRows.map((m) => [m.url, m]));
  const exportS3Cfg = safeJsonParse<StoredStorageConfig>(rawS3Json, DEFAULT_STORAGE_S3);
  const manifest = {
    version: "rin-export-v2" as const,
    source: "next" as const,
    exportedAt: new Date().toISOString(),
  };

  const exportComments: RinArchiveComment[] = commentRows.map((cm) => {
    const commentAuthor = cm.user_id ? userById.get(cm.user_id) : undefined;
    return {
      id: cm.id,
      feedId: cm.entry_id,
      entrySlug: entrySlugById.get(cm.entry_id) ?? null,
      parentId: cm.parent_id,
      authorUsername: commentAuthor?.username ?? null,
      content: cm.content,
      guestName: cm.guest_name || commentAuthor?.display_name || "",
      guestEmail: cm.guest_email,
      guestWebsite: cm.guest_website,
      approved: cm.status === "approved",
      status: cm.status as "approved" | "pending" | "rejected",
      createdAt: cm.created_at,
    };
  });

  return createRinArchiveZipStream(async (writer) => {
    await writer.writeDeflate("manifest.json", Buffer.from(JSON.stringify(manifest), "utf8"));
    await writer.writeDeflate("comments.json", Buffer.from(JSON.stringify(exportComments), "utf8"));

    const failedUrls = new Set<string>();
    const usedPostDirs = new Set<string>();
    const usedPageDirs = new Set<string>();

    const entryChunks = chunkArray(entryRows, 40);
    const chunkTrResults =
      entryChunks.length > 0
        ? await batchStatements(
            db,
            entryChunks.map((entryChunk) => {
              const ids = entryChunk.map((e) => e.id);
              const placeholders = ids.map(() => "?").join(", ");
              return db
                .prepare(
                  `SELECT id, entry_id, locale, title, summary, ai_summary, content_md, sort_order FROM entry_translations WHERE entry_id IN (${placeholders}) ORDER BY entry_id ASC, sort_order ASC, id ASC`,
                )
                .bind(...ids);
            }),
            50,
          )
        : [];
    for (let cIdx = 0; cIdx < entryChunks.length; cIdx += 1) {
      const entryChunk = entryChunks[cIdx]!;
      const chunkTrRes = chunkTrResults[cIdx];
      const chunkTrByEntry = new Map<
        number,
        Array<
          Pick<
            TableRow<"entry_translations">,
            | "id"
            | "entry_id"
            | "locale"
            | "title"
            | "summary"
            | "ai_summary"
            | "content_md"
            | "sort_order"
          >
        >
      >();
      for (const tr of (chunkTrRes?.results ?? []) as Array<
        Pick<
          TableRow<"entry_translations">,
          | "id"
          | "entry_id"
          | "locale"
          | "title"
          | "summary"
          | "ai_summary"
          | "content_md"
          | "sort_order"
        >
      >) {
        const list = chunkTrByEntry.get(tr.entry_id) ?? [];
        list.push(tr);
        chunkTrByEntry.set(tr.entry_id, list);
      }

      for (const e of entryChunk) {
        const type: EntryType = e.type === "page" ? "page" : "post";
        const rootDir = type === "page" ? "pages" : "posts";
        const used = type === "page" ? usedPageDirs : usedPostDirs;
        const folder = allocateUniqueFolderName(e.slug, String(e.id), used);
        const dir = `${rootDir}/${folder}`;
        const eTrs = chunkTrByEntry.get(e.id) ?? [];
        const tags = tagsByEntry.get(e.id) ?? [];

        let fileIdx = 0;
        const inlineDedupe = new Map<string, string>();
        const localUrlMap = new Map<string, string>();
        const pendingUrls = new Set<string>();
        if (e.cover_image) pendingUrls.add(e.cover_image);

        const pendingInline: Array<{ path: string; mimeType: string; bytes: Uint8Array }> = [];
        const processedTrs = eTrs.map((tr) => {
          const cleanedMd = extractInlineDataImagesToRelative(
            tr.content_md,
            (mimeType, ext, bytes, dedupeKey) => {
              const existing = inlineDedupe.get(dedupeKey);
              if (existing) return existing;
              fileIdx += 1;
              const filename = `${String(fileIdx).padStart(4, "0")}.${ext}`;
              const rel = `./${filename}`;
              inlineDedupe.set(dedupeKey, rel);
              pendingInline.push({ path: `${dir}/${filename}`, mimeType, bytes });
              return rel;
            },
          );
          for (const u of extractImageUrlsFromText(cleanedMd)) {
            pendingUrls.add(u);
          }
          return { tr, contentMd: cleanedMd };
        });
        for (const item of pendingInline) {
          await writer.writeImage(item.path, item.mimeType, item.bytes);
        }

        await fetchImagesConcurrently(
          [...pendingUrls],
          env,
          exportS3Cfg,
          mediaByUrl,
          failedUrls,
          async ({ url, bytes, mimeType }) => {
            const resolved = resolveImageMimeAndExt(bytes, mimeType, url);
            const isCoverOnly = url === e.cover_image && !localUrlMap.has(url);
            let filename: string;
            if (isCoverOnly) {
              filename = `cover.${resolved.ext}`;
            } else {
              fileIdx += 1;
              filename = `${String(fileIdx).padStart(4, "0")}.${resolved.ext}`;
            }
            localUrlMap.set(url, `./${filename}`);
            await writer.writeImage(`${dir}/${filename}`, resolved.mimeType, bytes);
          },
        );

        const rewrittenCover = e.cover_image ? rewriteExportUrls(e.cover_image, localUrlMap) : null;
        const entryStatus = e.status as EntryStatus;

        for (let idx = 0; idx < processedTrs.length; idx += 1) {
          const { tr, contentMd } = processedTrs[idx]!;
          const mdBody = rewriteExportUrls(contentMd, localUrlMap);
          const filename = idx === 0 ? `${dir}/index.md` : `${dir}/index.${tr.locale}.md`;
          const mdText = buildFeedMarkdownFile(
            {
              id: e.id,
              type,
              slug: e.slug,
              locale: tr.locale,
              title: tr.title,
              summary: tr.summary,
              aiSummary: tr.ai_summary,
              status: entryStatus,
              listed: Boolean(e.listed),
              pinned: Boolean(e.pinned),
              cover: rewrittenCover,
              tags,
              sortOrder: idx,
              createdAt: e.created_at,
              updatedAt: e.updated_at,
              publishedAt: e.published_at,
            },
            mdBody,
          );
          await writer.writeDeflate(filename, Buffer.from(mdText, "utf8"));
        }
      }
    }

    await exportArchiveMoments({ db, env, exportS3Cfg, mediaByUrl, failedUrls, writer });

    const friendAvatarUrls = [
      ...new Set(
        friendRows.map((fr) => fr.avatar_url?.trim()).filter((u): u is string => Boolean(u)),
      ),
    ];
    const friendAvatarMap = new Map<string, string>();
    let friendImgIdx = 0;
    await fetchImagesConcurrently(
      friendAvatarUrls,
      env,
      exportS3Cfg,
      mediaByUrl,
      failedUrls,
      async ({ url, bytes, mimeType }) => {
        const resolved = resolveImageMimeAndExt(bytes, mimeType, url);
        friendImgIdx += 1;
        const path = `friends/${String(friendImgIdx).padStart(4, "0")}.${resolved.ext}`;
        friendAvatarMap.set(url, `./${path}`);
        await writer.writeImage(path, resolved.mimeType, bytes);
      },
    );

    const exportFriends = friendRows.map((fr) => ({
      id: fr.id,
      name: fr.name,
      desc: fr.description,
      avatar: fr.avatar_url ? (friendAvatarMap.get(fr.avatar_url) ?? fr.avatar_url) : "",
      url: fr.site_url,
      rssUrl: fr.rss_url,
      accepted: fr.status === "approved",
      status: fr.status as "approved" | "pending" | "rejected",
      health: fr.health_status,
      sortOrder: fr.sort_order,
      createdAt: fr.created_at,
    }));
    await writer.writeDeflate("friends.json", Buffer.from(JSON.stringify(exportFriends), "utf8"));
    writer.close();
  });
}

export async function exportRinArchiveZip(db: RinDatabase, env: ServerEnv["Bindings"]) {
  const stream = await exportRinArchiveStream(db, env);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
