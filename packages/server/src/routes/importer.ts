import {
  type EntryStatus,
  type EntryType,
  ImportMarkdownSchema,
  type ImportResultDTO,
  ImportWordPressSchema,
  type InferOutput,
  SUPPORTED_LOCALES,
  type SupportedLocale,
} from "@openrin/contracts";
import { bumpCacheEpoch, fetchSiteContextFast, readSetting, SETTING_KEYS } from "@openrin/core";
import {
  findMany,
  findOne,
  insertRow,
  prepInsert,
  queryAll,
  type RinDatabase,
  sql,
  type TableRow,
  updateRow,
} from "@openrin/db";
import {
  detectFeatures,
  extractPlainText,
  injectHeadingIdsAndExtractToc,
  RENDER_VERSION,
  renderMarkdownEdgeFallback,
  sanitizeRenderedHtml,
} from "@openrin/markdown/edge";
import {
  buildRinArchiveZip,
  extractImageUrlsFromText,
  parseRinArchiveZip,
  type RinArchiveData,
  type RinArchiveFeed,
  type RinArchiveImageEntry,
  rewriteImageUrls,
} from "../archive.ts";
import type { ServerEnv } from "../env.ts";
import { AppError, validateJson } from "../errors.ts";
import { syncEntryFts } from "../fts.ts";
import { requirePermission } from "../middleware/auth.ts";
import { requireFeature } from "../middleware/feature.ts";
import { Router } from "../router.ts";
import { resolveR2Bucket, signAndFetchS3 } from "../storage.ts";
import type { StoredStorageConfig } from "./admin-settings.ts";
import {
  extractWxrTags,
  extractXmlTag,
  parseMarkdownFrontmatter,
  slugify,
  toIsoDate,
} from "./importer-parsers.ts";

function parseBoolField(val: unknown, fallback = true): boolean {
  if (val === "false" || val === "0") return false;
  if (val === "true" || val === "1") return true;
  return fallback;
}

function normalizeSiteUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, "").toLowerCase();
}

function normalizeTs(raw?: string | null): string {
  if (!raw) return "";
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? raw.trim() : d.toISOString().slice(0, 19);
}

function collectArchiveNeededImages(
  archive: RinArchiveData,
  scopes: { includeEntries: boolean; includeMoments: boolean; includeFriends: boolean },
): Set<string> {
  const needed = new Set<string>();
  if (scopes.includeEntries) {
    for (const f of archive.feeds) {
      if (f.coverImage) needed.add(f.coverImage);
      if (f.content) {
        for (const u of extractImageUrlsFromText(f.content)) needed.add(u);
      }
      for (const tr of f.translations ?? []) {
        for (const u of extractImageUrlsFromText(tr.contentMd ?? "")) needed.add(u);
      }
    }
  }
  if (scopes.includeMoments) {
    for (const m of archive.moments) {
      if (m.content) {
        for (const u of extractImageUrlsFromText(m.content)) needed.add(u);
      }
      for (const u of m.mediaUrls ?? []) needed.add(u);
      if (m.translations) {
        for (const tr of Object.values(m.translations)) {
          for (const u of extractImageUrlsFromText(tr.contentMd ?? "")) needed.add(u);
        }
      }
    }
  }
  if (scopes.includeFriends) {
    for (const fr of archive.friends) {
      if (fr.avatar) needed.add(fr.avatar);
    }
  }
  return needed;
}

async function syncTags(db: RinDatabase, entryId: number, rawTags: readonly string[]) {
  const unique = [...new Set(rawTags.map((t) => t.trim()).filter(Boolean))];
  const nowIso = new Date().toISOString();
  for (const name of unique) {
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

async function insertImportedEntry(params: {
  db: RinDatabase;
  d1: D1Database;
  authorId: number;
  locale: SupportedLocale;
  slug: string;
  title: string;
  summary: string;
  contentMd: string;
  rawHtml?: string;
  type: EntryType;
  status: EntryStatus;
  publishedAt: string | null;
  coverImage: string | null;
  tags: string[];
}): Promise<"imported" | "skipped"> {
  const existing = await findOne(params.db, "entries", { slug: params.slug });
  if (existing) {
    return "skipped";
  }

  const nowIso = new Date().toISOString();
  const compiled = params.rawHtml
    ? (() => {
        const clean = sanitizeRenderedHtml(params.rawHtml);
        const { html, toc } = injectHeadingIdsAndExtractToc(clean);
        const plainText = extractPlainText(html);
        return {
          renderedHtml: html,
          toc,
          features: detectFeatures(params.contentMd, html),
          plainText,
          renderVersion: RENDER_VERSION,
          renderMode: "edge-fallback" as const,
        };
      })()
    : renderMarkdownEdgeFallback(params.contentMd);

  const entryRow = await insertRow(params.db, "entries", {
    slug: params.slug,
    type: params.type,
    status: params.status,
    author_id: params.authorId,
    cover_image: params.coverImage,
    pinned: 0,
    listed: 1,
    published_at:
      params.status === "published" ? (params.publishedAt ?? nowIso) : params.publishedAt,
    created_at: params.publishedAt ?? nowIso,
    updated_at: nowIso,
  });

  await insertRow(params.db, "entry_translations", {
    entry_id: entryRow.id,
    locale: params.locale,
    title: params.title,
    summary: params.summary || compiled.plainText.slice(0, 160),
    ai_summary: null,
    content_md: params.contentMd,
    rendered_html: compiled.renderedHtml,
    toc_json: JSON.stringify(compiled.toc),
    features_json: JSON.stringify(compiled.features),
    render_version: compiled.renderVersion,
    render_mode: compiled.renderMode,
    plain_text: compiled.plainText,
    updated_at: nowIso,
  });

  await syncTags(params.db, entryRow.id, params.tags);
  await syncEntryFts(params.d1, entryRow.id, params.status, [
    {
      locale: params.locale,
      title: params.title,
      summary: params.summary,
      plainText: compiled.plainText,
    },
  ]);

  return "imported";
}

export function createImporterRoutes() {
  const app = new Router<ServerEnv>();
  app.use("*", requirePermission("site:manage"));
  app.use("*", requireFeature("importer"));

  app.post(
    "/markdown",
    validateJson(ImportMarkdownSchema, "importer.invalidMarkdownPayload"),
    async (c) => {
      const user = c.get("user")!;
      const db = c.get("db");
      const site = await fetchSiteContextFast(db);
      const input = c.req.valid<InferOutput<typeof ImportMarkdownSchema>>("json");

      const stats: ImportResultDTO = {
        importedEntries: 0,
        importedMoments: 0,
        importedFriends: 0,
        importedComments: 0,
        skipped: 0,
        errors: [],
      };

      for (let i = 0; i < input.items.length; i += 1) {
        const item = input.items[i]!;
        try {
          const parsed = parseMarkdownFrontmatter(item.content);
          const fallbackBase = item.filename
            ? item.filename.replace(/\.[^.]+$/, "")
            : `markdown-${i + 1}`;
          const title = parsed.title || fallbackBase;
          const entrySlug = slugify(parsed.slug || fallbackBase);
          const outcome = await insertImportedEntry({
            db,
            d1: c.get("rawDb"),
            authorId: user.id,
            locale: item.locale ?? site.i18n.defaultLocale,
            slug: entrySlug,
            title,
            summary: parsed.summary ?? "",
            contentMd: parsed.body,
            type: parsed.type ?? item.type ?? "post",
            status: parsed.status ?? "published",
            publishedAt: parsed.date ? toIsoDate(parsed.date) : null,
            coverImage: parsed.coverImage ?? null,
            tags: parsed.tags,
          });
          if (outcome === "imported") stats.importedEntries += 1;
          else stats.skipped += 1;
        } catch (err) {
          stats.errors.push(
            `${item.filename ?? `item #${i + 1}`}: ${err instanceof Error ? err.message : "import error"}`,
          );
        }
      }

      if (stats.importedEntries > 0) {
        await bumpCacheEpoch(db);
      }
      return c.json(stats);
    },
  );

  app.post(
    "/wordpress",
    validateJson(ImportWordPressSchema, "importer.invalidWordPressPayload"),
    async (c) => {
      const user = c.get("user")!;
      const db = c.get("db");
      const site = await fetchSiteContextFast(db);
      const input = c.req.valid<InferOutput<typeof ImportWordPressSchema>>("json");
      const locale = input.locale ?? site.i18n.defaultLocale;

      const stats: ImportResultDTO = {
        importedEntries: 0,
        importedMoments: 0,
        importedFriends: 0,
        importedComments: 0,
        skipped: 0,
        errors: [],
      };

      const itemBlocks = [...input.xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)].map(
        (m) => m[1] ?? "",
      );
      for (let i = 0; i < itemBlocks.length; i += 1) {
        const block = itemBlocks[i]!;
        try {
          const postType = extractXmlTag(block, "wp:post_type") || "post";
          if (postType !== "post" && postType !== "page") {
            stats.skipped += 1;
            continue;
          }

          const title = extractXmlTag(block, "title") || `wp-post-${i + 1}`;
          const postName = extractXmlTag(block, "wp:post_name") || title;
          const contentHtml = extractXmlTag(block, "content:encoded");
          const excerpt = extractXmlTag(block, "excerpt:encoded");
          const wpStatus = extractXmlTag(block, "wp:status");
          const postDate =
            extractXmlTag(block, "wp:post_date_gmt") || extractXmlTag(block, "wp:post_date");
          const status: EntryStatus =
            wpStatus === "publish" ? "published" : wpStatus === "draft" ? "draft" : "archived";

          const outcome = await insertImportedEntry({
            db,
            d1: c.get("rawDb"),
            authorId: user.id,
            locale,
            slug: slugify(postName, "wp"),
            title,
            summary: excerpt,
            contentMd: extractPlainText(contentHtml),
            rawHtml: contentHtml,
            type: postType === "page" ? "page" : "post",
            status,
            publishedAt: toIsoDate(postDate),
            coverImage: null,
            tags: extractWxrTags(block),
          });
          if (outcome === "imported") stats.importedEntries += 1;
          else stats.skipped += 1;
        } catch (err) {
          stats.errors.push(
            `wp item #${i + 1}: ${err instanceof Error ? err.message : "import error"}`,
          );
        }
      }

      if (stats.importedEntries > 0) {
        await bumpCacheEpoch(db);
      }
      return c.json(stats);
    },
  );

  app.post("/rin-archive", async (c) => {
    const user = c.get("user")!;
    const db = c.get("db");
    const body = await c.req.parseBody();
    const file = body.file;
    if (!(file instanceof File)) {
      throw new AppError("VALIDATION_ERROR", 400, "importer.zipFieldRequired");
    }

    const rawLocale = typeof body.locale === "string" ? body.locale : undefined;
    const includeEntries = parseBoolField(body.includeEntries, true);
    const includeMoments = parseBoolField(body.includeMoments, true);
    const includeFriends = parseBoolField(body.includeFriends, true);
    const includeComments = parseBoolField(body.includeComments, true);
    if (!includeEntries && !includeMoments && !includeFriends && !includeComments) {
      throw new AppError("VALIDATION_ERROR", 400, "importer.selectContentType");
    }

    const site = await fetchSiteContextFast(db);
    const locale: SupportedLocale =
      rawLocale && SUPPORTED_LOCALES.includes(rawLocale as SupportedLocale)
        ? (rawLocale as SupportedLocale)
        : site.i18n.defaultLocale;

    let archive: RinArchiveData;
    try {
      archive = parseRinArchiveZip(new Uint8Array(await file.arrayBuffer()));
    } catch (err) {
      if (err instanceof AppError) {
        throw err;
      }
      throw new AppError("VALIDATION_ERROR", 400, "importer.invalidZip");
    }

    const stats: ImportResultDTO = {
      importedEntries: 0,
      importedMoments: 0,
      importedFriends: 0,
      importedComments: 0,
      importedMedia: 0,
      skipped: 0,
      errors: [],
    };

    const urlRewriteMap = new Map<string, string>();
    const neededImageUrls = collectArchiveNeededImages(archive, {
      includeEntries,
      includeMoments,
      includeFriends,
    });
    const imagesToProcess = archive.images.filter((img) => neededImageUrls.has(img.originalUrl));
    const r2 = resolveR2Bucket(c.env);

    if (imagesToProcess.length > 0) {
      const existingMediaRows = await queryAll<{ url: string }>(
        db,
        sql`SELECT url FROM media_assets WHERE url IN ${sql.in(imagesToProcess.map((i) => i.originalUrl))}`,
      );
      const existingMediaUrls = new Set(existingMediaRows.map((m) => m.url));

      const s3Cfg = r2
        ? null
        : await readSetting<StoredStorageConfig>(db, SETTING_KEYS.STORAGE_S3, {
            s3Endpoint: "",
            s3Bucket: "",
            s3Region: "auto",
            s3AccessHost: "",
            s3AccessKeyId: "",
            s3ForcePathStyle: false,
            s3SecretAccessKey: "",
          });
      const hasS3 = Boolean(
        s3Cfg?.s3Endpoint && s3Cfg.s3Bucket && s3Cfg.s3AccessKeyId && s3Cfg.s3SecretAccessKey,
      );

      if (!r2 && !hasS3) {
        stats.errors.push(
          "No R2 or S3 media storage configured; kept original image URLs without uploading binary files.",
        );
      } else {
        const now = new Date();
        const yyyy = now.getUTCFullYear();
        const mm = String(now.getUTCMonth() + 1).padStart(2, "0");

        for (const img of imagesToProcess) {
          if (existingMediaUrls.has(img.originalUrl)) {
            continue;
          }
          const bytes = archive.imageFiles.get(img.path);
          if (!bytes || bytes.byteLength === 0) continue;
          try {
            const extMatch = img.path.match(/\.([a-z0-9]+)$/i);
            const ext = extMatch?.[1]?.toLowerCase() || "png";
            const key = `uploads/${yyyy}/${mm}/${crypto.randomUUID()}.${ext}`;
            let newUrl = "";
            let backend: "r2" | "s3" = "r2";
            if (r2) {
              await r2.bucket.put(key, bytes, {
                httpMetadata: { contentType: img.mimeType || "image/png" },
              });
              newUrl = `/blob/${key}`;
              backend = "r2";
            } else if (s3Cfg) {
              const uploaded = await signAndFetchS3(
                s3Cfg,
                "PUT",
                key,
                bytes,
                img.mimeType || "image/png",
              );
              newUrl = uploaded.publicUrl;
              backend = "s3";
            }

            await insertRow(db, "media_assets", {
              key,
              url: newUrl,
              mime_type: img.mimeType || "image/png",
              size_bytes: bytes.byteLength,
              storage_backend: backend,
              uploader_id: user.id,
              created_at: new Date().toISOString(),
            });
            existingMediaUrls.add(img.originalUrl);
            urlRewriteMap.set(img.originalUrl, newUrl);
            stats.importedMedia = (stats.importedMedia ?? 0) + 1;
          } catch (err) {
            stats.errors.push(
              `image ${img.path}: ${err instanceof Error ? err.message : "upload failed"}`,
            );
          }
        }
      }
    }

    const feedIdToEntryId = new Map<number, number>();
    if (includeEntries || includeComments) {
      for (let i = 0; i < archive.feeds.length; i += 1) {
        const f = archive.feeds[i]!;
        try {
          const rawSlug =
            (typeof f.alias === "string" && f.alias.trim()) ||
            (typeof f.slug === "string" && f.slug.trim()) ||
            (typeof f.id === "number" && Number.isSafeInteger(f.id) && f.id > 0
              ? String(f.id)
              : "") ||
            (typeof f.title === "string" && f.title.trim()) ||
            `feed-${i + 1}`;
          const slug = slugify(rawSlug, "rin");

          const existing = await findOne(db, "entries", { slug });
          if (existing) {
            if (typeof f.id === "number") feedIdToEntryId.set(f.id, existing.id);
            if (includeEntries) stats.skipped += 1;
            continue;
          }

          if (!includeEntries) {
            continue;
          }

          const nowIso = new Date().toISOString();
          const status: EntryStatus =
            f.status ?? (Number(f.draft ?? 0) === 1 ? "draft" : "published");
          const listed = f.listed !== undefined ? Boolean(Number(f.listed)) : true;
          const pinned = f.pinned !== undefined ? Boolean(Number(f.pinned)) : false;
          const createdAt = (f.createdAt ? toIsoDate(f.createdAt) : null) ?? nowIso;
          const publishedAt =
            status === "published" ? (f.publishedAt ? toIsoDate(f.publishedAt) : createdAt) : null;
          const fallbackCoverUrl =
            extractImageUrlsFromText(f.translations?.[0]?.contentMd ?? f.content ?? "")[0] ?? null;
          const rawCoverImage = f.coverImage?.trim() || fallbackCoverUrl;
          const coverImage = rawCoverImage ? rewriteImageUrls(rawCoverImage, urlRewriteMap) : null;

          const entryType: EntryType =
            f.type === "page" || f.type === "post" ? f.type : listed ? "post" : "page";
          const entryRow = await insertRow(db, "entries", {
            slug,
            type: entryType,
            status,
            author_id: user.id,
            cover_image: coverImage,
            pinned: pinned ? 1 : 0,
            listed: listed ? 1 : 0,
            published_at: publishedAt,
            created_at: createdAt,
            updated_at: (f.updatedAt ? toIsoDate(f.updatedAt) : null) ?? nowIso,
          });

          const trList =
            Array.isArray(f.translations) && f.translations.length > 0
              ? f.translations
              : [
                  {
                    locale,
                    title:
                      typeof f.title === "string" && f.title.trim()
                        ? f.title.trim()
                        : `Feed #${i + 1}`,
                    summary: typeof f.summary === "string" ? f.summary : "",
                    aiSummary: typeof f.aiSummary === "string" ? f.aiSummary : null,
                    contentMd: typeof f.content === "string" ? f.content : "",
                  },
                ];

          const ftsPayload: Array<{
            locale: string;
            title: string;
            summary: string;
            plainText: string;
          }> = [];
          for (const [sortOrder, tr] of trList.entries()) {
            const rewrittenMd = rewriteImageUrls(tr.contentMd ?? "", urlRewriteMap);
            const compiled = renderMarkdownEdgeFallback(rewrittenMd);
            const trLocale = SUPPORTED_LOCALES.includes(tr.locale as SupportedLocale)
              ? tr.locale
              : locale;
            const summary = (tr.summary ?? "").trim() || compiled.plainText.slice(0, 160);
            await insertRow(db, "entry_translations", {
              entry_id: entryRow.id,
              locale: trLocale,
              title: tr.title || slug,
              summary,
              ai_summary: tr.aiSummary ?? null,
              content_md: rewrittenMd,
              rendered_html: compiled.renderedHtml,
              toc_json: JSON.stringify(compiled.toc),
              features_json: JSON.stringify(compiled.features),
              render_version: compiled.renderVersion,
              render_mode: compiled.renderMode,
              plain_text: compiled.plainText,
              sort_order: sortOrder,
              updated_at: nowIso,
            });
            ftsPayload.push({
              locale: trLocale,
              title: tr.title || slug,
              summary,
              plainText: compiled.plainText,
            });
          }

          const tagNames = Array.isArray(f.tags) ? f.tags.map(String).filter(Boolean) : [];
          await syncTags(db, entryRow.id, tagNames);
          await syncEntryFts(c.get("rawDb"), entryRow.id, status, ftsPayload);

          if (typeof f.id === "number") {
            feedIdToEntryId.set(f.id, entryRow.id);
          }
          stats.importedEntries += 1;
        } catch (err) {
          stats.errors.push(
            `feed #${i + 1}: ${err instanceof Error ? err.message : "import error"}`,
          );
        }
      }
    }

    if (includeFriends && archive.friends.length > 0) {
      const existingFriendRows = await queryAll<{ site_url: string }>(
        db,
        sql`SELECT site_url FROM friends`,
      );
      const existingFriendUrls = new Set(
        existingFriendRows.map((fr) => normalizeSiteUrl(fr.site_url)),
      );

      for (const fr of archive.friends) {
        try {
          const name = typeof fr.name === "string" ? fr.name.trim() : "";
          const siteUrl = typeof fr.url === "string" ? fr.url.trim() : "";
          const avatarUrl = rewriteImageUrls(
            typeof fr.avatar === "string" ? fr.avatar.trim() : "",
            urlRewriteMap,
          );
          if (!name || !siteUrl || !avatarUrl) {
            stats.skipped += 1;
            continue;
          }
          const normUrl = normalizeSiteUrl(siteUrl);
          if (existingFriendUrls.has(normUrl)) {
            stats.skipped += 1;
            continue;
          }
          const friendStatus =
            fr.status ?? (Number(fr.accepted ?? 1) === 1 ? "approved" : "pending");
          const nowIso = new Date().toISOString();
          await insertRow(db, "friends", {
            name,
            description: typeof fr.desc === "string" ? fr.desc : "",
            avatar_url: avatarUrl,
            site_url: siteUrl,
            rss_url: typeof fr.rssUrl === "string" ? fr.rssUrl : null,
            status: friendStatus,
            health_status: "unknown",
            sort_order: Number(fr.sortOrder ?? 0) || 0,
            created_at: nowIso,
            updated_at: nowIso,
          });
          existingFriendUrls.add(normUrl);
          stats.importedFriends += 1;
        } catch {
          stats.skipped += 1;
        }
      }
    }

    if (includeMoments && archive.moments.length > 0) {
      const existingMomentRows = await queryAll<{ content_md: string; created_at: string }>(
        db,
        sql`SELECT content_md, created_at FROM moments`,
      );
      const existingMomentKeys = new Set(
        existingMomentRows.map((m) => `${m.content_md.trim()}\0${normalizeTs(m.created_at)}`),
      );
      const existingMomentContents = new Set(existingMomentRows.map((m) => m.content_md.trim()));

      for (const m of archive.moments) {
        try {
          const rawContent = typeof m.content === "string" ? m.content.trim() : "";
          if (!rawContent) {
            stats.skipped += 1;
            continue;
          }
          const rewrittenContent = rewriteImageUrls(rawContent, urlRewriteMap);
          const createdAtIso = m.createdAt ? toIsoDate(m.createdAt) : null;
          const momentKey = `${rewrittenContent.trim()}\0${normalizeTs(createdAtIso)}`;
          if (
            createdAtIso
              ? existingMomentKeys.has(momentKey)
              : existingMomentContents.has(rewrittenContent.trim())
          ) {
            stats.skipped += 1;
            continue;
          }

          const compiled = renderMarkdownEdgeFallback(rewrittenContent);
          const mediaUrls = Array.isArray(m.mediaUrls)
            ? m.mediaUrls.map((u) => rewriteImageUrls(u, urlRewriteMap))
            : [];
          const translationsMap: Record<string, { contentMd: string; renderedHtml: string }> = {};
          if (m.translations) {
            for (const [loc, tr] of Object.entries(m.translations)) {
              const md = rewriteImageUrls(tr.contentMd ?? "", urlRewriteMap);
              if (md) {
                translationsMap[loc] = {
                  contentMd: md,
                  renderedHtml: renderMarkdownEdgeFallback(md).renderedHtml,
                };
              }
            }
          }
          const nowIso = new Date().toISOString();
          await insertRow(db, "moments", {
            author_id: user.id,
            content_md: rewrittenContent,
            rendered_html: compiled.renderedHtml,
            media_json: JSON.stringify(mediaUrls),
            translations_json: JSON.stringify(translationsMap),
            created_at: createdAtIso ?? nowIso,
            updated_at: nowIso,
          });
          existingMomentKeys.add(momentKey);
          existingMomentContents.add(rewrittenContent.trim());
          stats.importedMoments += 1;
        } catch {
          stats.skipped += 1;
        }
      }
    }

    if (includeComments && archive.comments.length > 0) {
      const allUsers = await queryAll<{ id: number; username: string; display_name: string }>(
        db,
        sql`SELECT id, username, display_name FROM users`,
      );
      const userByUsername = new Map(allUsers.map((u) => [u.username, u]));
      const userDisplayById = new Map(allUsers.map((u) => [u.id, u.display_name]));

      const targetEntryIds = [...new Set(feedIdToEntryId.values())];
      const existingCommentsByKey = new Map<string, number>();
      if (targetEntryIds.length > 0) {
        const existingCommentRows = await queryAll<{
          id: number;
          entry_id: number;
          user_id: number | null;
          guest_name: string;
          content: string;
          created_at: string;
        }>(
          db,
          sql`SELECT id, entry_id, user_id, guest_name, content, created_at FROM comments WHERE entry_id IN ${sql.in(targetEntryIds)}`,
        );
        for (const row of existingCommentRows) {
          const tsKey = `${row.entry_id}\0${row.content.trim()}\0${normalizeTs(row.created_at)}`;
          existingCommentsByKey.set(tsKey, row.id);
          const authorName =
            (row.user_id ? userDisplayById.get(row.user_id) : undefined) ||
            row.guest_name ||
            "Guest";
          const fallbackKey = `${row.entry_id}\0${row.content.trim()}\0${authorName.trim().toLowerCase()}`;
          if (!existingCommentsByKey.has(fallbackKey)) {
            existingCommentsByKey.set(fallbackKey, row.id);
          }
        }
      }

      const sortedComments = [...archive.comments].sort((a, b) => {
        const aIsReply = a.parentId ? 1 : 0;
        const bIsReply = b.parentId ? 1 : 0;
        if (aIsReply !== bIsReply) return aIsReply - bIsReply;
        return Number(a.id ?? 0) - Number(b.id ?? 0);
      });

      const oldCommentIdToNewId = new Map<number, number>();
      const deferredParents: Array<{ newId: number; oldParentId: number }> = [];

      for (const cm of sortedComments) {
        try {
          const targetEntryId = feedIdToEntryId.get(Number(cm.feedId));
          const content = typeof cm.content === "string" ? cm.content.trim() : "";
          if (!targetEntryId || !content) {
            stats.skipped += 1;
            continue;
          }

          const createdAtIso = cm.createdAt ? toIsoDate(cm.createdAt) : null;
          const guestNameRaw =
            typeof cm.guestName === "string" && cm.guestName.trim() ? cm.guestName.trim() : "Guest";
          const tsKey = createdAtIso
            ? `${targetEntryId}\0${content}\0${normalizeTs(createdAtIso)}`
            : null;
          const fallbackKey = `${targetEntryId}\0${content}\0${guestNameRaw.toLowerCase()}`;
          const existingId =
            (tsKey ? existingCommentsByKey.get(tsKey) : undefined) ??
            existingCommentsByKey.get(fallbackKey);

          if (existingId !== undefined) {
            if (typeof cm.id === "number") {
              oldCommentIdToNewId.set(cm.id, existingId);
            }
            stats.skipped += 1;
            continue;
          }

          const matchedUser = cm.authorUsername ? userByUsername.get(cm.authorUsername) : undefined;
          const oldParentId =
            typeof cm.parentId === "number" && cm.parentId > 0 ? cm.parentId : null;
          const resolvedParentId =
            oldParentId !== null ? (oldCommentIdToNewId.get(oldParentId) ?? null) : null;

          const rawStatus = cm.status === "spam" ? "rejected" : cm.status;
          const commentStatus: "pending" | "approved" | "rejected" =
            rawStatus ?? (Number(cm.approved ?? 1) === 1 ? "approved" : "pending");

          const nowIso = new Date().toISOString();
          const inserted = await insertRow(db, "comments", {
            entry_id: targetEntryId,
            user_id: matchedUser?.id ?? null,
            parent_id: resolvedParentId,
            guest_name: matchedUser ? "" : guestNameRaw,
            guest_email: typeof cm.guestEmail === "string" ? cm.guestEmail : "",
            guest_website: typeof cm.guestWebsite === "string" ? cm.guestWebsite : "",
            content,
            status: commentStatus,
            created_at: createdAtIso ?? nowIso,
            updated_at: nowIso,
          });

          const insertedId = inserted.id;
          if (insertedId) {
            if (typeof cm.id === "number") {
              oldCommentIdToNewId.set(cm.id, insertedId);
            }
            if (oldParentId !== null && resolvedParentId === null) {
              deferredParents.push({ newId: insertedId, oldParentId });
            }
            if (tsKey) existingCommentsByKey.set(tsKey, insertedId);
            existingCommentsByKey.set(fallbackKey, insertedId);
          }
          stats.importedComments += 1;
        } catch {
          stats.skipped += 1;
        }
      }

      for (const item of deferredParents) {
        const resolvedParentId = oldCommentIdToNewId.get(item.oldParentId);
        if (resolvedParentId && resolvedParentId !== item.newId) {
          await updateRow(db, "comments", { parent_id: resolvedParentId }, { id: item.newId });
        }
      }
    }

    await bumpCacheEpoch(db);
    return c.json(stats);
  });

  app.get("/export", async (c) => {
    const db = c.get("db");
    const [entryRows, trRows, tagJoinRows, momentRows, commentRows, friendRows, userRows] =
      await Promise.all([
        findMany(db, "entries", { orderBy: "id ASC" }),
        findMany(db, "entry_translations", { orderBy: "sort_order ASC, id ASC" }),
        queryAll<{ entry_id: number; name: string }>(
          db,
          sql`SELECT et.entry_id, t.name FROM entry_tags et INNER JOIN tags t ON et.tag_id = t.id`,
        ),
        findMany(db, "moments", { orderBy: "id ASC" }),
        findMany(db, "comments", { orderBy: "id ASC" }),
        findMany(db, "friends", { orderBy: "sort_order ASC, id ASC" }),
        queryAll<{ id: number; username: string; display_name: string }>(
          db,
          sql`SELECT id, username, display_name FROM users`,
        ),
      ]);
    const userById = new Map(userRows.map((u) => [u.id, u]));

    const trByEntry = new Map<number, typeof trRows>();
    for (const tr of trRows) {
      const list = trByEntry.get(tr.entry_id) ?? [];
      list.push(tr);
      trByEntry.set(tr.entry_id, list);
    }

    const tagsByEntry = new Map<number, string[]>();
    for (const row of tagJoinRows) {
      const list = tagsByEntry.get(row.entry_id) ?? [];
      list.push(row.name);
      tagsByEntry.set(row.entry_id, list);
    }

    const imageUrls = new Set<string>();
    const exportFeeds: RinArchiveFeed[] = entryRows.map((e) => {
      const eTrs = trByEntry.get(e.id) ?? [];
      const primary = eTrs[0];
      if (e.cover_image) imageUrls.add(e.cover_image);
      for (const tr of eTrs) {
        for (const u of extractImageUrlsFromText(tr.content_md)) imageUrls.add(u);
      }
      return {
        id: e.id,
        type: e.type as EntryType,
        alias: e.slug,
        slug: e.slug,
        title: primary?.title ?? e.slug,
        summary: primary?.summary ?? "",
        aiSummary: primary?.ai_summary ?? null,
        content: primary?.content_md ?? "",
        listed: Boolean(e.listed),
        draft: e.status === "draft",
        status: e.status as EntryStatus,
        pinned: Boolean(e.pinned),
        coverImage: e.cover_image,
        tags: tagsByEntry.get(e.id) ?? [],
        translations: eTrs.map((tr) => ({
          locale: tr.locale,
          title: tr.title,
          summary: tr.summary,
          aiSummary: tr.ai_summary,
          contentMd: tr.content_md,
        })),
        createdAt: e.created_at,
        updatedAt: e.updated_at,
        publishedAt: e.published_at,
      };
    });

    const exportMoments = momentRows.map((m) => {
      for (const u of extractImageUrlsFromText(m.content_md)) imageUrls.add(u);
      let mediaUrls: string[] = [];
      try {
        mediaUrls = JSON.parse(m.media_json) as string[];
      } catch {
        mediaUrls = [];
      }
      for (const u of mediaUrls) imageUrls.add(u);
      let translations: Record<string, { contentMd: string }> | undefined;
      try {
        const parsed = JSON.parse(m.translations_json) as Record<string, { contentMd?: string }>;
        if (parsed && typeof parsed === "object" && Object.keys(parsed).length > 0) {
          translations = {};
          for (const [loc, val] of Object.entries(parsed)) {
            if (val?.contentMd) {
              translations[loc] = { contentMd: val.contentMd };
              for (const u of extractImageUrlsFromText(val.contentMd)) imageUrls.add(u);
            }
          }
        }
      } catch {
        translations = undefined;
      }
      return {
        id: m.id,
        content: m.content_md,
        ...(translations ? { translations } : {}),
        mediaUrls,
        createdAt: m.created_at,
        updatedAt: m.updated_at,
      };
    });

    const exportFriends = friendRows.map((fr) => {
      if (fr.avatar_url) imageUrls.add(fr.avatar_url);
      return {
        id: fr.id,
        name: fr.name,
        desc: fr.description,
        avatar: fr.avatar_url,
        url: fr.site_url,
        rssUrl: fr.rss_url,
        accepted: fr.status === "approved",
        status: fr.status as "approved" | "pending" | "rejected",
        health: fr.health_status,
        sortOrder: fr.sort_order,
        createdAt: fr.created_at,
      };
    });

    const exportComments = commentRows.map((cm) => {
      const commentAuthor = cm.user_id ? userById.get(cm.user_id) : undefined;
      return {
        id: cm.id,
        feedId: cm.entry_id,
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

    const images: RinArchiveImageEntry[] = [];
    const imageFiles = new Map<string, Uint8Array>();
    const urlList = [...imageUrls];
    const mediaRows =
      urlList.length > 0
        ? await queryAll<TableRow<"media_assets">>(
            db,
            sql`SELECT * FROM media_assets WHERE url IN ${sql.in(urlList)}`,
          )
        : [];
    const mediaByUrl = new Map(mediaRows.map((m) => [m.url, m]));
    const exportR2 = resolveR2Bucket(c.env);

    let imgIdx = 0;
    for (const url of urlList) {
      let bytes: Uint8Array | null = null;
      let mimeType = "image/png";
      const asset = mediaByUrl.get(url);
      if (asset?.storage_backend === "r2" && exportR2) {
        const obj = await exportR2.bucket.get(asset.key);
        if (obj) {
          bytes = new Uint8Array(await obj.arrayBuffer());
          mimeType = obj.httpMetadata?.contentType ?? asset.mime_type;
        }
      } else if (/^https?:\/\//i.test(url)) {
        try {
          const res = await fetch(url, { signal: AbortSignal.timeout(4000) });
          if (res.ok) {
            const len = Number(res.headers.get("content-length") ?? "0");
            if (len <= 10 * 1024 * 1024) {
              bytes = new Uint8Array(await res.arrayBuffer());
              mimeType = res.headers.get("content-type")?.split(";")[0]?.trim() || "image/png";
            }
          }
        } catch {
          // Skip unreachable external images cleanly
        }
      }
      if (!bytes || bytes.byteLength === 0) continue;
      imgIdx += 1;
      const ext = mimeType.split("/")[1]?.replace(/[^a-z0-9]/gi, "") || "png";
      const path = `images/${String(imgIdx).padStart(4, "0")}.${ext}`;
      images.push({ path, originalUrl: url, mimeType });
      imageFiles.set(path, bytes);
    }

    const zipBytes = buildRinArchiveZip({
      manifest: {
        version: "rin-export-v1",
        source: "next",
        exportedAt: new Date().toISOString(),
      },
      feeds: exportFeeds,
      moments: exportMoments,
      comments: exportComments,
      friends: exportFriends,
      images,
      imageFiles,
    });

    const dateTag = new Date().toISOString().slice(0, 10);
    return new Response(Buffer.from(zipBytes), {
      status: 200,
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="rin-backup-${dateTag}.zip"`,
      },
    });
  });

  return app;
}
