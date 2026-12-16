import {
  type EntryStatus,
  type EntryType,
  type I18nSettings,
  type ImportResultDTO,
  SUPPORTED_LOCALES,
  type SupportedLocale,
} from "@openrin/contracts";
import { DEFAULT_I18N_SETTINGS, prepareCacheEpochBumpStatement, SETTING_KEYS } from "@openrin/core";
import {
  batchStatements,
  chunkArray,
  prepInsert,
  prepUpdate,
  type RinDatabase,
  type TableRow,
} from "@openrin/db";
import { renderMarkdownEdgeFallback } from "@openrin/markdown/edge";
import { strToU8 } from "fflate";
import {
  buildRinArchiveZip,
  createRinArchiveZipStream,
  extractImageUrlsFromText,
  extractInlineDataImages,
  type InlineDataImageState,
  parseRinArchiveZip,
  type RinArchiveData,
  type RinArchiveFeed,
  type RinArchiveImageEntry,
  rewriteImageUrls,
} from "../archive.ts";
import type { ServerEnv } from "../env.ts";
import { AppError } from "../errors.ts";
import { prepareSyncEntryFtsStatements } from "../fts.ts";
import { resolveImageMimeAndExt } from "../image-mime.ts";
import { toIsoDate } from "../routes/importer-parsers.ts";
import { DEFAULT_STORAGE_S3, type StoredStorageConfig } from "../settings-store.ts";
import {
  getStorageObject,
  joinStorageKey,
  putStorageObject,
  readResponseBytesLimited,
  resolveR2Bucket,
} from "../storage.ts";
import { slugify as baseSlugify, safeJsonParse } from "../utils.ts";
import { prepareSyncTagsStatements } from "./entry-writer.ts";

const BATCH_CHUNK_SIZE = 50;
const IN_QUERY_CHUNK_SIZE = 80;
const MAX_EXPORT_IMAGE_BYTES = 10 * 1024 * 1024;
const EXPORT_FETCH_CONCURRENCY = 8;
const EXTERNAL_FETCH_TIMEOUT_MS = 3000;
const UPLOAD_CONCURRENCY = 6;

export function parsePositiveFeedId(raw: unknown): number | null {
  if (typeof raw === "number") {
    return Number.isSafeInteger(raw) && raw > 0 ? raw : null;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (/^[1-9]\d*$/.test(trimmed)) {
      const parsed = Number(trimmed);
      return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
    }
  }
  return null;
}

export function resolveArchiveFeedSlug(feed: Pick<RinArchiveFeed, "id" | "alias" | "slug">): {
  slug: string | null;
  feedId: number | null;
} {
  const feedId = parsePositiveFeedId(feed.id);
  const cleanExplicit = (val: unknown): string | null => {
    if (typeof val !== "string") return null;
    const trimmed = val.trim();
    if (!trimmed) return null;
    const cleaned = baseSlugify(trimmed, "");
    return cleaned || null;
  };

  const explicit = cleanExplicit(feed.alias) ?? cleanExplicit(feed.slug);
  if (explicit) {
    return { slug: explicit, feedId };
  }
  if (feedId !== null) {
    return { slug: String(feedId), feedId };
  }
  return { slug: null, feedId: null };
}

export function parseBoolField(val: unknown, fallback = true): boolean {
  if (val === "false" || val === "0") return false;
  if (val === "true" || val === "1") return true;
  return fallback;
}

export function normalizeSiteUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, "").toLowerCase();
}

export function normalizeTs(raw?: string | null): string {
  if (!raw) return "";
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? raw.trim() : d.toISOString().slice(0, 19);
}

export function collectArchiveNeededImages(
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
      if (typeof fr.avatar === "string" && fr.avatar.trim()) needed.add(fr.avatar.trim());
    }
  }
  return needed;
}

export async function importRinArchive(params: {
  db: RinDatabase;
  d1: D1Database;
  env: ServerEnv["Bindings"];
  userId: number;
  file: File;
  rawLocale?: string;
  includeEntries: boolean;
  includeMoments: boolean;
  includeFriends: boolean;
  includeComments: boolean;
}): Promise<ImportResultDTO> {
  const {
    db,
    d1,
    env,
    userId,
    file,
    includeEntries,
    includeMoments,
    includeFriends,
    includeComments,
  } = params;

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

  const explicitLocale =
    params.rawLocale && SUPPORTED_LOCALES.includes(params.rawLocale as SupportedLocale)
      ? (params.rawLocale as SupportedLocale)
      : null;
  const neededImageUrls = collectArchiveNeededImages(archive, {
    includeEntries,
    includeMoments,
    includeFriends,
  });
  const imagesToProcess = archive.images.filter((img) => neededImageUrls.has(img.originalUrl));
  const r2 = resolveR2Bucket(env);

  const needI18n = !explicitLocale;
  const needS3 = imagesToProcess.length > 0 && !r2;
  const needEntriesPre = (includeEntries || includeComments) && archive.feeds.length > 0;
  const needFriendsPre = includeFriends && archive.friends.length > 0;
  const needMomentsPre = includeMoments && archive.moments.length > 0;
  const needCommentsUsers = includeComments && archive.comments.length > 0;

  const preStmts: D1PreparedStatement[] = [];
  const preIdx: Record<string, number> = {};

  if (needI18n || needS3) {
    const keys = [
      ...(needI18n ? [SETTING_KEYS.I18N_CONFIG] : []),
      ...(needS3 ? [SETTING_KEYS.STORAGE_S3] : []),
    ];
    preIdx.settings = preStmts.length;
    preStmts.push(
      db
        .prepare(
          `SELECT key, value_json FROM site_settings WHERE key IN (${keys.map(() => "?").join(", ")})`,
        )
        .bind(...keys),
    );
  }
  if (imagesToProcess.length > 0) {
    preIdx.media = preStmts.length;
    preStmts.push(db.prepare("SELECT url FROM media_assets"));
  }
  if (needEntriesPre) {
    preIdx.entries = preStmts.length;
    preStmts.push(db.prepare("SELECT id, slug FROM entries"));
  }
  if (needFriendsPre) {
    preIdx.friends = preStmts.length;
    preStmts.push(db.prepare("SELECT site_url FROM friends"));
  }
  if (needMomentsPre) {
    preIdx.moments = preStmts.length;
    preStmts.push(db.prepare("SELECT content_md, created_at FROM moments"));
  }
  if (needCommentsUsers) {
    preIdx.users = preStmts.length;
    preStmts.push(db.prepare("SELECT id, username, display_name FROM users"));
  }

  const preResults = preStmts.length > 0 ? await db.batch(preStmts) : [];

  const settingsMap = new Map<string, string>();
  if (preIdx.settings !== undefined) {
    for (const r of (preResults[preIdx.settings]?.results ?? []) as Array<{
      key: string;
      value_json: string;
    }>) {
      settingsMap.set(r.key, r.value_json);
    }
  }
  const locale: SupportedLocale =
    explicitLocale ??
    safeJsonParse<I18nSettings>(settingsMap.get(SETTING_KEYS.I18N_CONFIG), DEFAULT_I18N_SETTINGS)
      .defaultLocale;

  const urlRewriteMap = new Map<string, string>();
  const mediaInsertStmts: D1PreparedStatement[] = [];

  if (imagesToProcess.length > 0) {
    const existingMediaUrls = new Set(
      ((preResults[preIdx.media!]?.results ?? []) as Array<{ url: string }>).map((m) => m.url),
    );
    const s3Cfg = r2
      ? null
      : safeJsonParse<StoredStorageConfig>(
          settingsMap.get(SETTING_KEYS.STORAGE_S3),
          DEFAULT_STORAGE_S3,
        );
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
      const uploadTargets: Array<{ img: RinArchiveImageEntry; bytes: Uint8Array }> = [];

      for (const img of imagesToProcess) {
        if (existingMediaUrls.has(img.originalUrl)) continue;
        const bytes = archive.imageFiles.get(img.path);
        if (!bytes || bytes.byteLength === 0) continue;
        existingMediaUrls.add(img.originalUrl);
        uploadTargets.push({ img, bytes });
      }

      let cursor = 0;
      const workerCount = Math.min(UPLOAD_CONCURRENCY, uploadTargets.length);
      await Promise.all(
        Array.from({ length: workerCount }, async () => {
          while (cursor < uploadTargets.length) {
            const idx = cursor;
            cursor += 1;
            const { img, bytes } = uploadTargets[idx]!;
            try {
              const { mimeType, ext } = resolveImageMimeAndExt(bytes, img.mimeType, img.path);
              const key = joinStorageKey(
                s3Cfg?.s3Folder ?? "",
                `uploads/${yyyy}/${mm}/${crypto.randomUUID()}.${ext}`,
              );
              const { url: newUrl, backend } = await putStorageObject(
                env,
                s3Cfg,
                key,
                bytes,
                mimeType,
              );
              mediaInsertStmts.push(
                prepInsert(db, "media_assets", {
                  key,
                  url: newUrl,
                  mime_type: mimeType,
                  size_bytes: bytes.byteLength,
                  storage_backend: backend,
                  uploader_id: userId,
                  created_at: new Date().toISOString(),
                }),
              );
              urlRewriteMap.set(img.originalUrl, newUrl);
              stats.importedMedia = (stats.importedMedia ?? 0) + 1;
            } catch (err) {
              stats.errors.push(
                `image ${img.path}: ${err instanceof Error ? err.message : "upload failed"}`,
              );
            }
          }
        }),
      );
    }
  }

  // Prepare Entries
  const feedIdToEntryId = new Map<number, number>();
  const existingEntryIdBySlug = new Map<string, number>();
  const preExistingEntryIds = new Set<number>();
  if (preIdx.entries !== undefined) {
    for (const row of (preResults[preIdx.entries]?.results ?? []) as Array<{
      id: number;
      slug: string;
    }>) {
      existingEntryIdBySlug.set(row.slug, row.id);
    }
  }

  interface PreparedArchiveFeed {
    feedId?: number;
    slug: string;
    needsAutoIdSlug: boolean;
    entryType: EntryType;
    status: EntryStatus;
    coverImage: string | null;
    pinned: number;
    listed: number;
    publishedAt: string | null;
    createdAt: string;
    updatedAt: string;
    tagNames: string[];
    translations: Array<{
      locale: string;
      title: string;
      summary: string;
      aiSummary: string | null;
      contentMd: string;
      renderedHtml: string;
      tocJson: string;
      featuresJson: string;
      renderVersion: number;
      renderMode: string;
      plainText: string;
      sortOrder: number;
    }>;
  }

  const feedsToInsert: PreparedArchiveFeed[] = [];
  if (includeEntries || includeComments) {
    for (let i = 0; i < archive.feeds.length; i += 1) {
      const f = archive.feeds[i]!;
      const { slug: resolvedSlug, feedId } = resolveArchiveFeedSlug(f);

      if (resolvedSlug !== null) {
        const existingId = existingEntryIdBySlug.get(resolvedSlug);
        if (existingId !== undefined) {
          if (feedId !== null) feedIdToEntryId.set(feedId, existingId);
          preExistingEntryIds.add(existingId);
          if (includeEntries) stats.skipped += 1;
          continue;
        }
      }
      if (!includeEntries) continue;

      const needsAutoIdSlug = resolvedSlug === null;
      const slug = resolvedSlug ?? `__pending_${crypto.randomUUID()}`;
      if (resolvedSlug !== null) {
        existingEntryIdBySlug.set(resolvedSlug, -1);
      }

      const nowIso = new Date().toISOString();
      const status: EntryStatus = f.status ?? (Number(f.draft ?? 0) === 1 ? "draft" : "published");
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

      const trList =
        Array.isArray(f.translations) && f.translations.length > 0
          ? f.translations
          : [
              {
                locale,
                title:
                  typeof f.title === "string" && f.title.trim() ? f.title.trim() : `Feed #${i + 1}`,
                summary: typeof f.summary === "string" ? f.summary : "",
                aiSummary: typeof f.aiSummary === "string" ? f.aiSummary : null,
                contentMd: typeof f.content === "string" ? f.content : "",
              },
            ];

      const preparedTrs = trList.map((tr, sortOrder) => {
        const rewrittenMd = rewriteImageUrls(tr.contentMd ?? "", urlRewriteMap);
        const compiled = renderMarkdownEdgeFallback(rewrittenMd);
        const trLocale = SUPPORTED_LOCALES.includes(tr.locale as SupportedLocale)
          ? tr.locale
          : locale;
        const summary = (tr.summary ?? "").trim() || compiled.plainText.slice(0, 160);
        return {
          locale: trLocale,
          title:
            tr.title ||
            (typeof f.title === "string" && f.title.trim()) ||
            resolvedSlug ||
            `Feed #${i + 1}`,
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
        };
      });

      feedsToInsert.push({
        feedId: feedId ?? undefined,
        slug,
        needsAutoIdSlug,
        entryType,
        status,
        coverImage,
        pinned: pinned ? 1 : 0,
        listed: listed ? 1 : 0,
        publishedAt,
        createdAt,
        updatedAt: (f.updatedAt ? toIsoDate(f.updatedAt) : null) ?? nowIso,
        tagNames: Array.isArray(f.tags) ? f.tags.map(String).filter(Boolean) : [],
        translations: preparedTrs,
      });
    }
  }

  // Prepare Friends
  const friendStmts: D1PreparedStatement[] = [];
  if (includeFriends && archive.friends.length > 0) {
    const existingFriendUrls = new Set(
      ((preResults[preIdx.friends!]?.results ?? []) as Array<{ site_url: string }>).map((fr) =>
        normalizeSiteUrl(fr.site_url),
      ),
    );
    const nowIso = new Date().toISOString();
    for (const fr of archive.friends) {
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
      existingFriendUrls.add(normUrl);
      const friendStatus = fr.status ?? (Number(fr.accepted ?? 1) === 1 ? "approved" : "pending");
      friendStmts.push(
        prepInsert(db, "friends", {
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
        }),
      );
      stats.importedFriends += 1;
    }
  }

  // Prepare Moments
  const momentStmts: D1PreparedStatement[] = [];
  if (includeMoments && archive.moments.length > 0) {
    const existingMomentRows = (preResults[preIdx.moments!]?.results ?? []) as Array<{
      content_md: string;
      created_at: string;
    }>;
    const existingMomentKeys = new Set(
      existingMomentRows.map((m) => `${m.content_md.trim()}\0${normalizeTs(m.created_at)}`),
    );
    const existingMomentContents = new Set(existingMomentRows.map((m) => m.content_md.trim()));
    const nowIso = new Date().toISOString();

    for (const m of archive.moments) {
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
      existingMomentKeys.add(momentKey);
      existingMomentContents.add(rewrittenContent.trim());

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
      momentStmts.push(
        prepInsert(db, "moments", {
          author_id: userId,
          content_md: rewrittenContent,
          rendered_html: compiled.renderedHtml,
          media_json: JSON.stringify(mediaUrls),
          translations_json: JSON.stringify(translationsMap),
          created_at: createdAtIso ?? nowIso,
          updated_at: nowIso,
        }),
      );
      stats.importedMoments += 1;
    }
  }

  // RTT 2: Root writes (media_assets, new entries RETURNING id, friends, moments)
  const rootStmts: D1PreparedStatement[] = [
    ...mediaInsertStmts,
    ...feedsToInsert.map((f) =>
      prepInsert(
        db,
        "entries",
        {
          slug: f.slug,
          type: f.entryType,
          status: f.status,
          author_id: userId,
          cover_image: f.coverImage,
          pinned: f.pinned,
          listed: f.listed,
          published_at: f.publishedAt,
          created_at: f.createdAt,
          updated_at: f.updatedAt,
        },
        { returning: true },
      ),
    ),
    ...friendStmts,
    ...momentStmts,
  ];

  const feedInsertOffset = mediaInsertStmts.length;
  const rootResults = await batchStatements(db, rootStmts, BATCH_CHUNK_SIZE);

  const nowIso = new Date().toISOString();
  const childStmts: D1PreparedStatement[] = [];
  for (let i = 0; i < feedsToInsert.length; i += 1) {
    const f = feedsToInsert[i]!;
    const inserted = rootResults[feedInsertOffset + i]?.results?.[0] as
      | TableRow<"entries">
      | undefined;
    if (!inserted) continue;

    if (f.feedId !== undefined) {
      feedIdToEntryId.set(f.feedId, inserted.id);
    }
    if (f.needsAutoIdSlug) {
      const idStr = String(inserted.id);
      const finalSlug = existingEntryIdBySlug.has(idStr) ? `post-${idStr}` : idStr;
      existingEntryIdBySlug.set(finalSlug, inserted.id);
      childStmts.push(prepUpdate(db, "entries", { slug: finalSlug }, { id: inserted.id }));
    }
    stats.importedEntries += 1;

    for (const tr of f.translations) {
      childStmts.push(
        prepInsert(db, "entry_translations", {
          entry_id: inserted.id,
          locale: tr.locale,
          title: tr.title,
          summary: tr.summary,
          ai_summary: tr.aiSummary,
          content_md: tr.contentMd,
          rendered_html: tr.renderedHtml,
          toc_json: tr.tocJson,
          features_json: tr.featuresJson,
          render_version: tr.renderVersion,
          render_mode: tr.renderMode,
          plain_text: tr.plainText,
          sort_order: tr.sortOrder,
          updated_at: nowIso,
        }),
      );
    }
    childStmts.push(
      ...prepareSyncTagsStatements(db, inserted.id, f.tagNames, { replace: false, nowIso }),
      ...prepareSyncEntryFtsStatements(
        d1,
        inserted.id,
        f.status,
        f.translations.map((tr) => ({
          locale: tr.locale,
          title: tr.title,
          summary: tr.summary,
          plainText: tr.plainText,
        })),
        { skipDelete: true },
      ),
    );
  }

  // Also batch existing comments lookup into RTT 3 when needed
  const preIdsList = [...preExistingEntryIds];
  let existingCommentsReadIdx = -1;
  let existingCommentsChunkCount = 0;
  if (includeComments && archive.comments.length > 0 && preIdsList.length > 0) {
    existingCommentsReadIdx = childStmts.length;
    for (const chunk of chunkArray(preIdsList, IN_QUERY_CHUNK_SIZE)) {
      childStmts.push(
        db
          .prepare(
            `SELECT id, entry_id, user_id, guest_name, content, created_at FROM comments WHERE entry_id IN (${chunk.map(() => "?").join(", ")})`,
          )
          .bind(...chunk),
      );
      existingCommentsChunkCount += 1;
    }
  }

  const hasCommentsToProcess = includeComments && archive.comments.length > 0;
  const hasAnyImportedRoot =
    stats.importedEntries > 0 ||
    stats.importedMoments > 0 ||
    stats.importedFriends > 0 ||
    (stats.importedMedia ?? 0) > 0;
  if (!hasCommentsToProcess && hasAnyImportedRoot) {
    childStmts.push(prepareCacheEpochBumpStatement(db, nowIso));
  }

  const childResults = await batchStatements(db, childStmts, BATCH_CHUNK_SIZE);

  // RTT 4+: Comments
  if (hasCommentsToProcess) {
    const allUsers = (preResults[preIdx.users!]?.results ?? []) as Array<{
      id: number;
      username: string;
      display_name: string;
    }>;
    const userByUsername = new Map(allUsers.map((u) => [u.username, u]));
    const userDisplayById = new Map(allUsers.map((u) => [u.id, u.display_name]));

    const existingCommentsByKey = new Map<string, number>();
    if (existingCommentsReadIdx >= 0) {
      for (let k = 0; k < existingCommentsChunkCount; k += 1) {
        const existingCommentRows = (childResults[existingCommentsReadIdx + k]?.results ??
          []) as Array<{
          id: number;
          entry_id: number;
          user_id: number | null;
          guest_name: string;
          content: string;
          created_at: string;
        }>;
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
    }

    const oldCommentIdToNewId = new Map<number, number>();
    interface PendingComment {
      oldId?: number;
      entryId: number;
      userId: number | null;
      oldParentId: number | null;
      guestName: string;
      guestEmail: string;
      guestWebsite: string;
      content: string;
      status: "pending" | "approved" | "rejected";
      createdAt: string;
      tsKey: string | null;
      fallbackKey: string;
    }
    const pending: PendingComment[] = [];

    for (const cm of archive.comments) {
      const parsedFeedId = parsePositiveFeedId(cm.feedId);
      const targetEntryId = parsedFeedId !== null ? feedIdToEntryId.get(parsedFeedId) : undefined;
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
      const oldParentId = typeof cm.parentId === "number" && cm.parentId > 0 ? cm.parentId : null;
      const rawStatus = cm.status === "spam" ? "rejected" : cm.status;
      const commentStatus: "pending" | "approved" | "rejected" =
        rawStatus ?? (Number(cm.approved ?? 1) === 1 ? "approved" : "pending");

      pending.push({
        oldId: typeof cm.id === "number" ? cm.id : undefined,
        entryId: targetEntryId,
        userId: matchedUser?.id ?? null,
        oldParentId,
        guestName: matchedUser ? "" : guestNameRaw,
        guestEmail: typeof cm.guestEmail === "string" ? cm.guestEmail : "",
        guestWebsite: typeof cm.guestWebsite === "string" ? cm.guestWebsite : "",
        content,
        status: commentStatus,
        createdAt: createdAtIso ?? nowIso,
        tsKey,
        fallbackKey,
      });
    }

    let remaining = pending;
    const deferredParents: Array<{ newId: number; oldParentId: number }> = [];

    while (remaining.length > 0) {
      const ready: PendingComment[] = [];
      const nextRemaining: PendingComment[] = [];
      for (const item of remaining) {
        if (item.oldParentId === null || oldCommentIdToNewId.has(item.oldParentId)) {
          ready.push(item);
        } else {
          nextRemaining.push(item);
        }
      }

      const wave = ready.length > 0 ? ready : remaining;
      const isForceFlush = ready.length === 0;
      if (isForceFlush) remaining = [];
      else remaining = nextRemaining;

      for (let start = 0; start < wave.length; start += BATCH_CHUNK_SIZE) {
        const chunk = wave.slice(start, start + BATCH_CHUNK_SIZE);
        const res = await db.batch(
          chunk.map((item) =>
            prepInsert(
              db,
              "comments",
              {
                entry_id: item.entryId,
                user_id: item.userId,
                parent_id:
                  item.oldParentId !== null
                    ? (oldCommentIdToNewId.get(item.oldParentId) ?? null)
                    : null,
                guest_name: item.guestName,
                guest_email: item.guestEmail,
                guest_website: item.guestWebsite,
                content: item.content,
                status: item.status,
                created_at: item.createdAt,
                updated_at: nowIso,
              },
              { returning: true },
            ),
          ),
        );

        for (let j = 0; j < chunk.length; j += 1) {
          const item = chunk[j]!;
          const inserted = res[j]?.results?.[0] as TableRow<"comments"> | undefined;
          if (!inserted) continue;
          if (item.oldId !== undefined) {
            oldCommentIdToNewId.set(item.oldId, inserted.id);
          }
          if (item.oldParentId !== null && !oldCommentIdToNewId.has(item.oldParentId)) {
            deferredParents.push({ newId: inserted.id, oldParentId: item.oldParentId });
          }
          if (item.tsKey) existingCommentsByKey.set(item.tsKey, inserted.id);
          existingCommentsByKey.set(item.fallbackKey, inserted.id);
          stats.importedComments += 1;
        }
      }
    }

    const finalStmts: D1PreparedStatement[] = [];
    for (const item of deferredParents) {
      const resolvedParentId = oldCommentIdToNewId.get(item.oldParentId);
      if (resolvedParentId && resolvedParentId !== item.newId) {
        finalStmts.push(
          prepUpdate(db, "comments", { parent_id: resolvedParentId }, { id: item.newId }),
        );
      }
    }
    finalStmts.push(prepareCacheEpochBumpStatement(db, nowIso));
    await db.batch(finalStmts);
  }

  return stats;
}

async function prepareRinArchiveExport(db: RinDatabase) {
  const [
    entryBatchRes,
    trBatchRes,
    tagBatchRes,
    momentBatchRes,
    commentBatchRes,
    friendBatchRes,
    userBatchRes,
    mediaBatchRes,
    s3SettingRes,
  ] = await db.batch([
    db.prepare("SELECT * FROM entries ORDER BY id ASC"),
    db.prepare("SELECT * FROM entry_translations ORDER BY sort_order ASC, id ASC"),
    db.prepare(
      "SELECT et.entry_id, t.name FROM entry_tags et INNER JOIN tags t ON et.tag_id = t.id",
    ),
    db.prepare("SELECT * FROM moments ORDER BY id ASC"),
    db.prepare("SELECT * FROM comments ORDER BY id ASC"),
    db.prepare("SELECT * FROM friends ORDER BY sort_order ASC, id ASC"),
    db.prepare("SELECT id, username, display_name FROM users"),
    db.prepare("SELECT id, key, url, mime_type, storage_backend FROM media_assets"),
    db
      .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
      .bind(SETTING_KEYS.STORAGE_S3),
  ]);

  const entryRows = (entryBatchRes?.results ?? []) as TableRow<"entries">[];
  const trRows = (trBatchRes?.results ?? []) as TableRow<"entry_translations">[];
  const tagJoinRows = (tagBatchRes?.results ?? []) as Array<{ entry_id: number; name: string }>;
  const momentRows = (momentBatchRes?.results ?? []) as TableRow<"moments">[];
  const commentRows = (commentBatchRes?.results ?? []) as TableRow<"comments">[];
  const friendRows = (friendBatchRes?.results ?? []) as TableRow<"friends">[];
  const userRows = (userBatchRes?.results ?? []) as Array<{
    id: number;
    username: string;
    display_name: string;
  }>;
  const mediaRows = (mediaBatchRes?.results ?? []) as Array<{
    id: number;
    key: string;
    url: string;
    mime_type: string;
    storage_backend: string;
  }>;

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

  let imgIdx = 0;
  const nextImageIndex = () => {
    imgIdx += 1;
    return imgIdx;
  };
  const inlineState: InlineDataImageState = {
    nextIndex: nextImageIndex,
    dedupe: new Map(),
    images: [],
    imageFiles: new Map(),
  };

  const imageUrls = new Set<string>();
  const exportFeeds: RinArchiveFeed[] = entryRows.map((e) => {
    const eTrs = trByEntry.get(e.id) ?? [];
    if (e.cover_image) imageUrls.add(e.cover_image);
    const translations = eTrs.map((tr) => {
      const contentMd = extractInlineDataImages(tr.content_md, inlineState);
      for (const u of extractImageUrlsFromText(contentMd)) {
        if (!u.startsWith("rin-inline://")) imageUrls.add(u);
      }
      return {
        locale: tr.locale,
        title: tr.title,
        summary: tr.summary,
        aiSummary: tr.ai_summary,
        contentMd,
      };
    });
    const primary = translations[0];
    return {
      id: e.id,
      type: e.type as EntryType,
      alias: e.slug,
      slug: e.slug,
      title: primary?.title ?? e.slug,
      summary: primary?.summary ?? "",
      aiSummary: primary?.aiSummary ?? null,
      content: primary?.contentMd ?? "",
      listed: Boolean(e.listed),
      draft: e.status === "draft",
      status: e.status as EntryStatus,
      pinned: Boolean(e.pinned),
      coverImage: e.cover_image,
      tags: tagsByEntry.get(e.id) ?? [],
      translations,
      createdAt: e.created_at,
      updatedAt: e.updated_at,
      publishedAt: e.published_at,
    };
  });

  const exportMoments = momentRows.map((m) => {
    const content = extractInlineDataImages(m.content_md, inlineState);
    for (const u of extractImageUrlsFromText(content)) {
      if (!u.startsWith("rin-inline://")) imageUrls.add(u);
    }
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
            const cleanedMd = extractInlineDataImages(val.contentMd, inlineState);
            translations[loc] = { contentMd: cleanedMd };
            for (const u of extractImageUrlsFromText(cleanedMd)) {
              if (!u.startsWith("rin-inline://")) imageUrls.add(u);
            }
          }
        }
      }
    } catch {
      translations = undefined;
    }
    return {
      id: m.id,
      content,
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

  const urlList = [...imageUrls];
  const mediaByUrl = new Map(mediaRows.map((m) => [m.url, m]));
  const rawS3Json = (s3SettingRes?.results?.[0] as { value_json?: string } | undefined)?.value_json;
  const exportS3Cfg = safeJsonParse<StoredStorageConfig>(rawS3Json, DEFAULT_STORAGE_S3);

  return {
    manifest: {
      version: "rin-export-v1" as const,
      source: "next" as const,
      exportedAt: new Date().toISOString(),
    },
    exportFeeds,
    exportMoments,
    exportComments,
    exportFriends,
    inlineState,
    urlList,
    mediaByUrl,
    exportS3Cfg,
    nextImageIndex,
  };
}

async function fetchArchiveExportImage(
  url: string,
  env: ServerEnv["Bindings"],
  exportS3Cfg: StoredStorageConfig,
  mediaByUrl: ReadonlyMap<
    string,
    { id: number; key: string; url: string; mime_type: string; storage_backend: string }
  >,
): Promise<{ bytes: Uint8Array; mimeType: string } | null> {
  let bytes: Uint8Array | null = null;
  let mimeType = "image/png";
  const asset = mediaByUrl.get(url);
  if (asset) {
    const stored = await getStorageObject(env, exportS3Cfg, asset.key, asset.storage_backend);
    if (stored) {
      bytes = stored.bytes;
      mimeType = stored.contentType || asset.mime_type;
    }
  } else if (/^https?:\/\//i.test(url)) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(EXTERNAL_FETCH_TIMEOUT_MS) });
      if (res.ok) {
        bytes = await readResponseBytesLimited(res, MAX_EXPORT_IMAGE_BYTES);
        mimeType = res.headers.get("content-type")?.split(";")[0]?.trim() || "image/png";
      } else {
        await res.body?.cancel().catch(() => {});
      }
    } catch {
      // Skip unreachable external images cleanly
    }
  }
  if (!bytes || bytes.byteLength === 0) return null;
  return { bytes, mimeType };
}

async function fetchImagesConcurrently(
  urlList: readonly string[],
  env: ServerEnv["Bindings"],
  exportS3Cfg: StoredStorageConfig,
  mediaByUrl: ReadonlyMap<
    string,
    { id: number; key: string; url: string; mime_type: string; storage_backend: string }
  >,
  onImage: (entry: { url: string; bytes: Uint8Array; mimeType: string }) => void,
): Promise<void> {
  if (urlList.length === 0) return;
  let cursor = 0;
  const workerCount = Math.min(EXPORT_FETCH_CONCURRENCY, urlList.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < urlList.length) {
        const currentUrl = urlList[cursor];
        cursor += 1;
        if (!currentUrl) continue;
        const fetched = await fetchArchiveExportImage(currentUrl, env, exportS3Cfg, mediaByUrl);
        if (!fetched) continue;
        onImage({ url: currentUrl, ...fetched });
      }
    }),
  );
}

export async function exportRinArchiveStream(
  db: RinDatabase,
  env: ServerEnv["Bindings"],
): Promise<ReadableStream<Uint8Array>> {
  const prepared = await prepareRinArchiveExport(db);
  return createRinArchiveZipStream(async (writer) => {
    writer.writeDeflate("manifest.json", strToU8(JSON.stringify(prepared.manifest)));
    writer.writeDeflate("feeds.json", strToU8(JSON.stringify(prepared.exportFeeds)));
    writer.writeDeflate("moments.json", strToU8(JSON.stringify(prepared.exportMoments)));
    writer.writeDeflate("comments.json", strToU8(JSON.stringify(prepared.exportComments)));
    writer.writeDeflate("friends.json", strToU8(JSON.stringify(prepared.exportFriends)));

    const images: RinArchiveImageEntry[] = [...prepared.inlineState.images];
    const inlineMimeByPath = new Map(
      prepared.inlineState.images.map((img) => [img.path, img.mimeType]),
    );
    for (const [path, bytes] of prepared.inlineState.imageFiles) {
      writer.writeImage(path, inlineMimeByPath.get(path) ?? "image/png", bytes);
    }

    await fetchImagesConcurrently(
      prepared.urlList,
      env,
      prepared.exportS3Cfg,
      prepared.mediaByUrl,
      ({ url, bytes, mimeType }) => {
        const idx = prepared.nextImageIndex();
        const resolved = resolveImageMimeAndExt(bytes, mimeType, url);
        const path = `images/${String(idx).padStart(4, "0")}.${resolved.ext}`;
        images.push({ path, originalUrl: url, mimeType: resolved.mimeType });
        writer.writeImage(path, resolved.mimeType, bytes);
      },
    );

    writer.writeDeflate("images.json", strToU8(JSON.stringify(images)));
    writer.close();
  });
}

export async function exportRinArchiveZip(db: RinDatabase, env: ServerEnv["Bindings"]) {
  const prepared = await prepareRinArchiveExport(db);
  const images: RinArchiveImageEntry[] = [...prepared.inlineState.images];
  const imageFiles = new Map<string, Uint8Array>(prepared.inlineState.imageFiles);

  await fetchImagesConcurrently(
    prepared.urlList,
    env,
    prepared.exportS3Cfg,
    prepared.mediaByUrl,
    ({ url, bytes, mimeType }) => {
      const idx = prepared.nextImageIndex();
      const resolved = resolveImageMimeAndExt(bytes, mimeType, url);
      const path = `images/${String(idx).padStart(4, "0")}.${resolved.ext}`;
      images.push({ path, originalUrl: url, mimeType: resolved.mimeType });
      imageFiles.set(path, bytes);
    },
  );

  return buildRinArchiveZip({
    manifest: prepared.manifest,
    feeds: prepared.exportFeeds,
    moments: prepared.exportMoments,
    comments: prepared.exportComments,
    friends: prepared.exportFriends,
    images,
    imageFiles,
  });
}
