import { vValidator } from "@hono/valibot-validator";
import {
  type EntryStatus,
  type EntryType,
  ImportMarkdownSchema,
  type ImportResultDTO,
  ImportWordPressSchema,
  SUPPORTED_LOCALES,
  type SupportedLocale,
} from "@rin/contracts";
import { bumpCacheEpoch, DirectDataProvider, readSetting, SETTING_KEYS } from "@rin/core";
import {
  comments,
  entries,
  entryTags,
  entryTranslations,
  friends,
  mediaAssets,
  moments,
  type RinDatabase,
  tags,
  users,
} from "@rin/db";
import {
  detectFeatures,
  extractPlainText,
  injectHeadingIdsAndExtractToc,
  RENDER_VERSION,
  renderMarkdownEdgeFallback,
  sanitizeRenderedHtml,
} from "@rin/markdown/edge";
import { asc, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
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
import { AppError, validationErrorResponse } from "../errors.ts";
import { syncEntryFts } from "../fts.ts";
import { requirePermission } from "../middleware/auth.ts";
import { requireFeature } from "../middleware/feature.ts";
import { resolveR2Bucket, signAndFetchS3 } from "../storage.ts";
import type { StoredStorageConfig } from "./admin-settings.ts";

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

function slugify(raw: string, fallbackPrefix = "imported"): string {
  const clean = raw
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}-]+/gu, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return clean || `${fallbackPrefix}-${Date.now()}`;
}

function unquoteYaml(val: string): string {
  const trimmed = val.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

interface ParsedMarkdownFrontmatter {
  title?: string;
  slug?: string;
  summary?: string;
  date?: string;
  status?: EntryStatus;
  type?: EntryType;
  coverImage?: string;
  tags: string[];
  body: string;
}

function parseMarkdownFrontmatter(raw: string): ParsedMarkdownFrontmatter {
  const normalized = raw.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) {
    return { tags: [], body: normalized };
  }

  const endIdx = normalized.indexOf("\n---\n", 4);
  if (endIdx < 0) {
    return { tags: [], body: normalized };
  }

  const header = normalized.slice(4, endIdx);
  const body = normalized.slice(endIdx + 5).trimStart();
  const result: ParsedMarkdownFrontmatter = { tags: [], body };

  let readingTagList = false;
  for (const line of header.split("\n")) {
    if (readingTagList && /^\s*-\s+/.test(line)) {
      result.tags.push(unquoteYaml(line.replace(/^\s*-\s+/, "")));
      continue;
    }
    readingTagList = false;

    const colonIdx = line.indexOf(":");
    if (colonIdx <= 0) continue;
    const key = line.slice(0, colonIdx).trim().toLowerCase();
    const rawVal = line.slice(colonIdx + 1).trim();

    if (key === "tags") {
      if (!rawVal) {
        readingTagList = true;
      } else if (rawVal.startsWith("[") && rawVal.endsWith("]")) {
        for (const part of rawVal.slice(1, -1).split(",")) {
          const item = unquoteYaml(part);
          if (item) result.tags.push(item);
        }
      } else {
        for (const part of rawVal.split(",")) {
          const item = unquoteYaml(part);
          if (item) result.tags.push(item);
        }
      }
      continue;
    }

    const val = unquoteYaml(rawVal);
    if (key === "title") result.title = val;
    else if (key === "slug") result.slug = val;
    else if (key === "summary" || key === "description" || key === "excerpt") result.summary = val;
    else if (key === "date" || key === "published" || key === "publishedat") result.date = val;
    else if (key === "cover" || key === "coverimage" || key === "avatar") result.coverImage = val;
    else if (key === "status" && (val === "draft" || val === "published" || val === "archived")) {
      result.status = val;
    } else if (key === "type" && (val === "post" || val === "page")) {
      result.type = val;
    }
  }

  return result;
}

async function syncTags(db: RinDatabase, entryId: number, rawTags: readonly string[]) {
  const unique = [...new Set(rawTags.map((t) => t.trim()).filter(Boolean))];
  for (const name of unique) {
    const tagSlug = slugify(name, "tag");
    let tagRow = (await db.select().from(tags).where(eq(tags.slug, tagSlug)).limit(1))[0];
    if (!tagRow) {
      const inserted = await db
        .insert(tags)
        .values({ slug: tagSlug, name })
        .onConflictDoNothing()
        .returning();
      tagRow =
        inserted[0] ?? (await db.select().from(tags).where(eq(tags.slug, tagSlug)).limit(1))[0];
    }
    if (tagRow) {
      await db.insert(entryTags).values({ entryId, tagId: tagRow.id }).onConflictDoNothing();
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
  const existing = await params.db
    .select({ id: entries.id })
    .from(entries)
    .where(eq(entries.slug, params.slug))
    .limit(1);
  if (existing[0]) {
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

  const inserted = await params.db
    .insert(entries)
    .values({
      slug: params.slug,
      type: params.type,
      status: params.status,
      authorId: params.authorId,
      coverImage: params.coverImage,
      pinned: false,
      listed: true,
      publishedAt:
        params.status === "published" ? (params.publishedAt ?? nowIso) : params.publishedAt,
      createdAt: params.publishedAt ?? nowIso,
      updatedAt: nowIso,
    })
    .returning();

  const entryRow = inserted[0];
  if (!entryRow) {
    return "skipped";
  }

  await params.db.insert(entryTranslations).values({
    entryId: entryRow.id,
    locale: params.locale,
    title: params.title,
    summary: params.summary || compiled.plainText.slice(0, 160),
    aiSummary: null,
    contentMd: params.contentMd,
    renderedHtml: compiled.renderedHtml,
    tocJson: JSON.stringify(compiled.toc),
    featuresJson: JSON.stringify(compiled.features),
    renderVersion: compiled.renderVersion,
    renderMode: compiled.renderMode,
    plainText: compiled.plainText,
    updatedAt: nowIso,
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

function unwrapCdata(raw: string): string {
  return raw
    .replace(/^<!\[CDATA\[/, "")
    .replace(/\]\]>$/, "")
    .trim();
}

function extractXmlTag(block: string, tagName: string): string {
  const escaped = tagName.replace(/:/g, "\\:");
  const re = new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`, "i");
  const match = block.match(re);
  return match?.[1] ? unwrapCdata(match[1]) : "";
}

function extractWxrTags(block: string): string[] {
  const results: string[] = [];
  const re = /<category[^>]*domain="post_tag"[^>]*>([\s\S]*?)<\/category>/gi;
  let match = re.exec(block);
  while (match) {
    if (match[1]) {
      const name = unwrapCdata(match[1]);
      if (name) results.push(name);
    }
    match = re.exec(block);
  }
  return results;
}

function toIsoDate(raw: string): string | null {
  if (!raw || raw.startsWith("0000-00-00")) return null;
  const normalized = raw.includes("T") ? raw : `${raw.replace(" ", "T")}Z`;
  const parsed = new Date(normalized);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

export function createImporterRoutes() {
  const app = new Hono<ServerEnv>();
  app.use("*", requirePermission("site:manage"));
  app.use("*", requireFeature("importer"));

  app.post(
    "/markdown",
    vValidator("json", ImportMarkdownSchema, (result, c) => {
      if (!result.success) {
        return validationErrorResponse(c, "importer.invalidMarkdownPayload", result.issues);
      }
    }),
    async (c) => {
      const user = c.get("user")!;
      const db = c.get("db");
      const site = await new DirectDataProvider(db).getSiteContext();
      const input = c.req.valid("json");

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
    vValidator("json", ImportWordPressSchema, (result, c) => {
      if (!result.success) {
        return validationErrorResponse(c, "importer.invalidWordPressPayload", result.issues);
      }
    }),
    async (c) => {
      const user = c.get("user")!;
      const db = c.get("db");
      const site = await new DirectDataProvider(db).getSiteContext();
      const input = c.req.valid("json");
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

    const site = await new DirectDataProvider(db).getSiteContext();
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
      const existingMediaRows = await db
        .select({ url: mediaAssets.url })
        .from(mediaAssets)
        .where(
          inArray(
            mediaAssets.url,
            imagesToProcess.map((i) => i.originalUrl),
          ),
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

            await db.insert(mediaAssets).values({
              key,
              url: newUrl,
              mimeType: img.mimeType || "image/png",
              sizeBytes: bytes.byteLength,
              storageBackend: backend,
              uploaderId: user.id,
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
            (typeof f.title === "string" && f.title.trim()) ||
            `feed-${i + 1}`;
          const slug = slugify(rawSlug, "rin");

          const existing = await db
            .select({ id: entries.id })
            .from(entries)
            .where(eq(entries.slug, slug))
            .limit(1);
          if (existing[0]) {
            if (typeof f.id === "number") feedIdToEntryId.set(f.id, existing[0].id);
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
          const coverImage = f.coverImage ? rewriteImageUrls(f.coverImage, urlRewriteMap) : null;

          const entryType: EntryType =
            f.type === "page" || f.type === "post" ? f.type : listed ? "post" : "page";
          const inserted = await db
            .insert(entries)
            .values({
              slug,
              type: entryType,
              status,
              authorId: user.id,
              coverImage,
              pinned,
              listed,
              publishedAt,
              createdAt,
              updatedAt: (f.updatedAt ? toIsoDate(f.updatedAt) : null) ?? nowIso,
            })
            .returning();
          const entryRow = inserted[0];
          if (!entryRow) {
            stats.skipped += 1;
            continue;
          }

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
            await db.insert(entryTranslations).values({
              entryId: entryRow.id,
              locale: trLocale,
              title: tr.title || slug,
              summary,
              aiSummary: tr.aiSummary ?? null,
              contentMd: rewrittenMd,
              renderedHtml: compiled.renderedHtml,
              tocJson: JSON.stringify(compiled.toc),
              featuresJson: JSON.stringify(compiled.features),
              renderVersion: compiled.renderVersion,
              renderMode: compiled.renderMode,
              plainText: compiled.plainText,
              sortOrder,
              updatedAt: nowIso,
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
      const existingFriendRows = await db.select({ siteUrl: friends.siteUrl }).from(friends);
      const existingFriendUrls = new Set(
        existingFriendRows.map((fr) => normalizeSiteUrl(fr.siteUrl)),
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
          await db.insert(friends).values({
            name,
            description: typeof fr.desc === "string" ? fr.desc : "",
            avatarUrl,
            siteUrl,
            rssUrl: typeof fr.rssUrl === "string" ? fr.rssUrl : null,
            status: friendStatus,
            healthStatus: "unknown",
            sortOrder: Number(fr.sortOrder ?? 0) || 0,
          });
          existingFriendUrls.add(normUrl);
          stats.importedFriends += 1;
        } catch {
          stats.skipped += 1;
        }
      }
    }

    if (includeMoments && archive.moments.length > 0) {
      const existingMomentRows = await db
        .select({ contentMd: moments.contentMd, createdAt: moments.createdAt })
        .from(moments);
      const existingMomentKeys = new Set(
        existingMomentRows.map((m) => `${m.contentMd.trim()}\0${normalizeTs(m.createdAt)}`),
      );
      const existingMomentContents = new Set(existingMomentRows.map((m) => m.contentMd.trim()));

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
          await db.insert(moments).values({
            authorId: user.id,
            contentMd: rewrittenContent,
            renderedHtml: compiled.renderedHtml,
            mediaJson: JSON.stringify(mediaUrls),
            translationsJson: JSON.stringify(translationsMap),
            createdAt: createdAtIso ?? undefined,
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
      const allUsers = await db
        .select({ id: users.id, username: users.username, displayName: users.displayName })
        .from(users);
      const userByUsername = new Map(allUsers.map((u) => [u.username, u]));
      const userDisplayById = new Map(allUsers.map((u) => [u.id, u.displayName]));

      const targetEntryIds = [...new Set(feedIdToEntryId.values())];
      const existingCommentsByKey = new Map<string, number>();
      if (targetEntryIds.length > 0) {
        const existingCommentRows = await db
          .select({
            id: comments.id,
            entryId: comments.entryId,
            userId: comments.userId,
            guestName: comments.guestName,
            content: comments.content,
            createdAt: comments.createdAt,
          })
          .from(comments)
          .where(inArray(comments.entryId, targetEntryIds));
        for (const row of existingCommentRows) {
          const tsKey = `${row.entryId}\0${row.content.trim()}\0${normalizeTs(row.createdAt)}`;
          existingCommentsByKey.set(tsKey, row.id);
          const authorName =
            (row.userId ? userDisplayById.get(row.userId) : undefined) || row.guestName || "Guest";
          const fallbackKey = `${row.entryId}\0${row.content.trim()}\0${authorName.trim().toLowerCase()}`;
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

          const insertedRows = await db
            .insert(comments)
            .values({
              entryId: targetEntryId,
              userId: matchedUser?.id ?? null,
              parentId: resolvedParentId,
              guestName: matchedUser ? "" : guestNameRaw,
              guestEmail: typeof cm.guestEmail === "string" ? cm.guestEmail : "",
              guestWebsite: typeof cm.guestWebsite === "string" ? cm.guestWebsite : "",
              content,
              status: commentStatus,
              createdAt: createdAtIso ?? undefined,
            })
            .returning({ id: comments.id });

          const insertedId = insertedRows[0]?.id;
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
          await db
            .update(comments)
            .set({ parentId: resolvedParentId })
            .where(eq(comments.id, item.newId));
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
        db.select().from(entries).orderBy(asc(entries.id)),
        db
          .select()
          .from(entryTranslations)
          .orderBy(asc(entryTranslations.sortOrder), asc(entryTranslations.id)),
        db
          .select({ entryId: entryTags.entryId, name: tags.name })
          .from(entryTags)
          .innerJoin(tags, eq(entryTags.tagId, tags.id)),
        db.select().from(moments).orderBy(asc(moments.id)),
        db.select().from(comments).orderBy(asc(comments.id)),
        db.select().from(friends).orderBy(asc(friends.sortOrder), asc(friends.id)),
        db
          .select({ id: users.id, username: users.username, displayName: users.displayName })
          .from(users),
      ]);
    const userById = new Map(userRows.map((u) => [u.id, u]));

    const trByEntry = new Map<number, typeof trRows>();
    for (const tr of trRows) {
      const list = trByEntry.get(tr.entryId) ?? [];
      list.push(tr);
      trByEntry.set(tr.entryId, list);
    }

    const tagsByEntry = new Map<number, string[]>();
    for (const row of tagJoinRows) {
      const list = tagsByEntry.get(row.entryId) ?? [];
      list.push(row.name);
      tagsByEntry.set(row.entryId, list);
    }

    const imageUrls = new Set<string>();
    const exportFeeds: RinArchiveFeed[] = entryRows.map((e) => {
      const eTrs = trByEntry.get(e.id) ?? [];
      const primary = eTrs[0];
      if (e.coverImage) imageUrls.add(e.coverImage);
      for (const tr of eTrs) {
        for (const u of extractImageUrlsFromText(tr.contentMd)) imageUrls.add(u);
      }
      return {
        id: e.id,
        type: e.type,
        alias: e.slug,
        slug: e.slug,
        title: primary?.title ?? e.slug,
        summary: primary?.summary ?? "",
        aiSummary: primary?.aiSummary ?? null,
        content: primary?.contentMd ?? "",
        listed: e.listed,
        draft: e.status === "draft",
        status: e.status,
        pinned: e.pinned,
        coverImage: e.coverImage,
        tags: tagsByEntry.get(e.id) ?? [],
        translations: eTrs.map((tr) => ({
          locale: tr.locale,
          title: tr.title,
          summary: tr.summary,
          aiSummary: tr.aiSummary,
          contentMd: tr.contentMd,
        })),
        createdAt: e.createdAt,
        updatedAt: e.updatedAt,
        publishedAt: e.publishedAt,
      };
    });

    const exportMoments = momentRows.map((m) => {
      for (const u of extractImageUrlsFromText(m.contentMd)) imageUrls.add(u);
      let mediaUrls: string[] = [];
      try {
        mediaUrls = JSON.parse(m.mediaJson) as string[];
      } catch {
        mediaUrls = [];
      }
      for (const u of mediaUrls) imageUrls.add(u);
      let translations: Record<string, { contentMd: string }> | undefined;
      try {
        const parsed = JSON.parse(m.translationsJson) as Record<string, { contentMd?: string }>;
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
        content: m.contentMd,
        ...(translations ? { translations } : {}),
        mediaUrls,
        createdAt: m.createdAt,
        updatedAt: m.updatedAt,
      };
    });

    const exportFriends = friendRows.map((fr) => {
      if (fr.avatarUrl) imageUrls.add(fr.avatarUrl);
      return {
        id: fr.id,
        name: fr.name,
        desc: fr.description,
        avatar: fr.avatarUrl,
        url: fr.siteUrl,
        rssUrl: fr.rssUrl,
        accepted: fr.status === "approved",
        status: fr.status,
        health: fr.healthStatus,
        sortOrder: fr.sortOrder,
        createdAt: fr.createdAt,
      };
    });

    const exportComments = commentRows.map((cm) => {
      const commentAuthor = cm.userId ? userById.get(cm.userId) : undefined;
      return {
        id: cm.id,
        feedId: cm.entryId,
        parentId: cm.parentId,
        authorUsername: commentAuthor?.username ?? null,
        content: cm.content,
        guestName: cm.guestName || commentAuthor?.displayName || "",
        guestEmail: cm.guestEmail,
        guestWebsite: cm.guestWebsite,
        approved: cm.status === "approved",
        status: cm.status,
        createdAt: cm.createdAt,
      };
    });

    const images: RinArchiveImageEntry[] = [];
    const imageFiles = new Map<string, Uint8Array>();
    const urlList = [...imageUrls];
    const mediaRows =
      urlList.length > 0
        ? await db.select().from(mediaAssets).where(inArray(mediaAssets.url, urlList))
        : [];
    const mediaByUrl = new Map(mediaRows.map((m) => [m.url, m]));
    const exportR2 = resolveR2Bucket(c.env);

    let imgIdx = 0;
    for (const url of urlList) {
      let bytes: Uint8Array | null = null;
      let mimeType = "image/png";
      const asset = mediaByUrl.get(url);
      if (asset?.storageBackend === "r2" && exportR2) {
        const obj = await exportR2.bucket.get(asset.key);
        if (obj) {
          bytes = new Uint8Array(await obj.arrayBuffer());
          mimeType = obj.httpMetadata?.contentType ?? asset.mimeType;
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
