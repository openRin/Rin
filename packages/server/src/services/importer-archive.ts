import { Buffer } from "node:buffer";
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
import {
  buildFeedMarkdownFile,
  buildMomentMarkdownFile,
  createRinArchiveZipStream,
  extractImageUrlsFromText,
  extractInlineDataImagesToRelative,
  parseRinArchiveZip,
  type RinArchiveComment,
  type RinArchiveData,
  type RinArchiveFeed,
  type RinArchiveImageEntry,
} from "../archive.ts";
import {
  allocateUniqueFolderName,
  resolveArchiveRelativePath,
  rewriteRelativeRefsInText,
} from "../archive-yaml.ts";
import type { ServerEnv } from "../env.ts";
import { AppError } from "../errors.ts";
import { prepareSyncEntryFtsStatements } from "../fts.ts";
import { resolveImageMimeAndExt } from "../image-mime.ts";
import { DEFAULT_STORAGE_S3, type StoredStorageConfig } from "../settings-store.ts";
import {
  getStorageObject,
  joinStorageKey,
  putStorageObject,
  readResponseBytesLimited,
  resolveR2Bucket,
} from "../storage.ts";
import { enqueueTaskBatch, requireTaskQueue } from "../task-queue.ts";
import { slugify as baseSlugify, safeJsonParse } from "../utils.ts";
import { prepareSyncTagsStatements } from "./entry-writer.ts";
import { toIsoDate } from "./importer-parsers.ts";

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

function collectArchiveNeededTargets(
  archive: RinArchiveData,
  scopes: { includeEntries: boolean; includeMoments: boolean; includeFriends: boolean },
): { neededPaths: Set<string>; neededUrls: Set<string> } {
  const neededPaths = new Set<string>();
  const neededUrls = new Set<string>();
  const recordRef = (baseDir: string, ref: string | null | undefined) => {
    if (!ref) return;
    const trimmed = ref.trim();
    if (!trimmed) return;
    neededUrls.add(trimmed);
    const zipPath = resolveArchiveRelativePath(baseDir, trimmed);
    if (zipPath) neededPaths.add(zipPath);
  };

  if (scopes.includeEntries) {
    for (const f of archive.feeds) {
      const dir = f.baseDir ?? "";
      recordRef(dir, f.coverImage);
      if (f.content) {
        for (const u of extractImageUrlsFromText(f.content)) recordRef(dir, u);
      }
      for (const tr of f.translations ?? []) {
        for (const u of extractImageUrlsFromText(tr.contentMd ?? "")) recordRef(dir, u);
      }
    }
  }
  if (scopes.includeMoments) {
    for (const m of archive.moments) {
      const dir = m.baseDir ?? "";
      if (m.content) {
        for (const u of extractImageUrlsFromText(m.content)) recordRef(dir, u);
      }
      for (const u of m.mediaUrls ?? []) recordRef(dir, u);
      if (m.translations) {
        for (const tr of Object.values(m.translations)) {
          for (const u of extractImageUrlsFromText(tr.contentMd ?? "")) recordRef(dir, u);
        }
      }
    }
  }
  if (scopes.includeFriends) {
    for (const fr of archive.friends) {
      recordRef(fr.baseDir ?? "", fr.avatar);
    }
  }
  return { neededPaths, neededUrls };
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
    archive = await parseRinArchiveZip(new Uint8Array(await file.arrayBuffer()));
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
  const isV2 = archive.manifest.version === "rin-export-v2";
  const { neededPaths, neededUrls } = collectArchiveNeededTargets(archive, {
    includeEntries,
    includeMoments,
    includeFriends,
  });
  const imagesToProcess = archive.images.filter((img) =>
    isV2 ? neededPaths.has(img.path) : neededUrls.has(img.originalUrl),
  );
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
  const zipPathToUploadedUrl = new Map<string, string>();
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

      interface UploadGroup {
        bytes: Uint8Array;
        sampleImg: RinArchiveImageEntry;
        paths: string[];
        originalUrls: string[];
      }
      const uploadGroupsByHash = new Map<string, UploadGroup>();
      const seenPaths = new Set<string>();

      for (const img of imagesToProcess) {
        if (seenPaths.has(img.path)) continue;
        if (!isV2 && existingMediaUrls.has(img.originalUrl)) continue;
        const bytes = archive.imageFiles.get(img.path);
        if (!bytes || bytes.byteLength === 0) continue;
        seenPaths.add(img.path);

        const digest = new Uint8Array(
          await crypto.subtle.digest("SHA-256", bytes as unknown as BufferSource),
        );
        const hashHex = Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
        const existingGroup = uploadGroupsByHash.get(hashHex);
        if (existingGroup) {
          existingGroup.paths.push(img.path);
          if (!isV2) existingGroup.originalUrls.push(img.originalUrl);
        } else {
          uploadGroupsByHash.set(hashHex, {
            bytes,
            sampleImg: img,
            paths: [img.path],
            originalUrls: isV2 ? [] : [img.originalUrl],
          });
        }
      }

      const uploadTargets = [...uploadGroupsByHash.values()];
      let cursor = 0;
      const workerCount = Math.min(UPLOAD_CONCURRENCY, uploadTargets.length);
      await Promise.all(
        Array.from({ length: workerCount }, async () => {
          while (cursor < uploadTargets.length) {
            const idx = cursor;
            cursor += 1;
            const group = uploadTargets[idx]!;
            const { sampleImg, bytes } = group;
            try {
              const { mimeType, ext } = resolveImageMimeAndExt(
                bytes,
                sampleImg.mimeType,
                sampleImg.path,
              );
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
              for (const p of group.paths) {
                zipPathToUploadedUrl.set(p, newUrl);
              }
              for (const u of group.originalUrls) {
                urlRewriteMap.set(u, newUrl);
              }
              stats.importedMedia = (stats.importedMedia ?? 0) + 1;
            } catch (err) {
              stats.errors.push(
                `image ${sampleImg.path}: ${err instanceof Error ? err.message : "upload failed"}`,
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
      const entryBaseDir = f.baseDir ?? "";
      const fallbackCoverUrl =
        extractImageUrlsFromText(f.translations?.[0]?.contentMd ?? f.content ?? "")[0] ?? null;
      const rawCoverImage = f.coverImage?.trim() || fallbackCoverUrl;
      const coverImage = rawCoverImage
        ? rewriteRelativeRefsInText(
            `![](${rawCoverImage})`,
            entryBaseDir,
            zipPathToUploadedUrl,
            urlRewriteMap,
          ).slice(4, -1)
        : null;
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

      const defaultFeaturesJson = JSON.stringify({
        hasCode: false,
        hasMath: false,
        hasMermaid: false,
        hasImages: false,
      });
      const preparedTrs = trList.map((tr, sortOrder) => {
        const rewrittenMd = rewriteRelativeRefsInText(
          tr.contentMd ?? "",
          entryBaseDir,
          zipPathToUploadedUrl,
          urlRewriteMap,
        );
        const trLocale = SUPPORTED_LOCALES.includes(tr.locale as SupportedLocale)
          ? tr.locale
          : locale;
        const summary = (tr.summary ?? "").trim();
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
          renderedHtml: "",
          tocJson: "[]",
          featuresJson: defaultFeaturesJson,
          renderVersion: 0,
          renderMode: "edge-fallback" as const,
          plainText: "",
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
      const rawAvatar = typeof fr.avatar === "string" ? fr.avatar.trim() : "";
      const avatarUrl = rawAvatar
        ? rewriteRelativeRefsInText(
            `![](${rawAvatar})`,
            fr.baseDir ?? "",
            zipPathToUploadedUrl,
            urlRewriteMap,
          ).slice(4, -1)
        : "";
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
      const momentBaseDir = m.baseDir ?? "";
      const rewrittenContent = rewriteRelativeRefsInText(
        rawContent,
        momentBaseDir,
        zipPathToUploadedUrl,
        urlRewriteMap,
      );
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

      const mediaUrls = Array.isArray(m.mediaUrls)
        ? m.mediaUrls.map((u) =>
            rewriteRelativeRefsInText(
              `![](${u})`,
              momentBaseDir,
              zipPathToUploadedUrl,
              urlRewriteMap,
            ).slice(4, -1),
          )
        : [];
      const translationsMap: Record<string, { contentMd: string; renderedHtml: string }> = {};
      if (m.translations) {
        for (const [loc, tr] of Object.entries(m.translations)) {
          const md = rewriteRelativeRefsInText(
            tr.contentMd ?? "",
            momentBaseDir,
            zipPathToUploadedUrl,
            urlRewriteMap,
          );
          if (md) {
            translationsMap[loc] = {
              contentMd: md,
              renderedHtml: "",
            };
          }
        }
      }
      momentStmts.push(
        prepInsert(
          db,
          "moments",
          {
            author_id: userId,
            content_md: rewrittenContent,
            rendered_html: "",
            media_json: JSON.stringify(mediaUrls),
            translations_json: JSON.stringify(translationsMap),
            created_at: createdAtIso ?? nowIso,
            updated_at: nowIso,
          },
          { returning: true },
        ),
      );
      stats.importedMoments += 1;
    }
  }

  if (feedsToInsert.length > 0 || momentStmts.length > 0) {
    requireTaskQueue(env);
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
  const momentInsertOffset = mediaInsertStmts.length + feedsToInsert.length + friendStmts.length;
  const rootResults = await batchStatements(db, rootStmts, BATCH_CHUNK_SIZE);

  const compileTasks: Array<{ type: string; data: Record<string, unknown> }> = [];
  for (let i = 0; i < momentStmts.length; i += 1) {
    const insertedMoment = rootResults[momentInsertOffset + i]?.results?.[0] as
      | TableRow<"moments">
      | undefined;
    if (insertedMoment) {
      compileTasks.push({
        type: "moments:compile",
        data: { momentId: insertedMoment.id },
      });
    }
  }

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
      compileTasks.push({
        type: "entries:compile-translation",
        data: { entryId: inserted.id, locale: tr.locale },
      });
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
      const slugFallbackId =
        typeof cm.entrySlug === "string" && cm.entrySlug
          ? existingEntryIdBySlug.get(cm.entrySlug)
          : undefined;
      const targetEntryId =
        (parsedFeedId !== null ? feedIdToEntryId.get(parsedFeedId) : undefined) ??
        (slugFallbackId !== undefined && slugFallbackId > 0 ? slugFallbackId : undefined);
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

  if (compileTasks.length > 0) {
    await enqueueTaskBatch(env, compileTasks);
  }

  return stats;
}

async function fetchArchiveExportImage(
  url: string,
  env: ServerEnv["Bindings"],
  exportS3Cfg: StoredStorageConfig,
  mediaByUrl: ReadonlyMap<
    string,
    { id: number; key: string; url: string; mime_type: string; storage_backend: string }
  >,
  failedUrls: Set<string>,
): Promise<{ bytes: Uint8Array; mimeType: string } | null> {
  if (failedUrls.has(url)) return null;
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
  if (!bytes || bytes.byteLength === 0) {
    failedUrls.add(url);
    return null;
  }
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
  failedUrls: Set<string>,
  onImage: (entry: { url: string; bytes: Uint8Array; mimeType: string }) => Promise<void> | void,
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
        const fetched = await fetchArchiveExportImage(
          currentUrl,
          env,
          exportS3Cfg,
          mediaByUrl,
          failedUrls,
        );
        if (!fetched) continue;
        await onImage({ url: currentUrl, ...fetched });
      }
    }),
  );
}

function rewriteExportUrls(text: string, localMap: ReadonlyMap<string, string>): string {
  if (!text || localMap.size === 0) return text;
  let next = text;
  for (const [oldUrl, relPath] of localMap) {
    if (oldUrl !== relPath && next.includes(oldUrl)) {
      next = next.split(oldUrl).join(relPath);
    }
  }
  return next;
}

export async function exportRinArchiveStream(
  db: RinDatabase,
  env: ServerEnv["Bindings"],
): Promise<ReadableStream<Uint8Array>> {
  const [
    entryBatchRes,
    tagBatchRes,
    commentBatchRes,
    friendBatchRes,
    userBatchRes,
    mediaBatchRes,
    s3SettingRes,
  ] = await db.batch([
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

  const entryRows = (entryBatchRes?.results ?? []) as TableRow<"entries">[];
  const tagJoinRows = (tagBatchRes?.results ?? []) as Array<{ entry_id: number; name: string }>;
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
  const entrySlugById = new Map(entryRows.map((e) => [e.id, e.slug]));
  const tagsByEntry = new Map<number, string[]>();
  for (const row of tagJoinRows) {
    const list = tagsByEntry.get(row.entry_id) ?? [];
    list.push(row.name);
    tagsByEntry.set(row.entry_id, list);
  }

  const mediaByUrl = new Map(mediaRows.map((m) => [m.url, m]));
  const rawS3Json = (s3SettingRes?.results?.[0] as { value_json?: string } | undefined)?.value_json;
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

    for (const entryChunk of chunkArray(entryRows, 40)) {
      const ids = entryChunk.map((e) => e.id);
      const placeholders = ids.map(() => "?").join(", ");
      const chunkTrRes = await db
        .prepare(
          `SELECT id, entry_id, locale, title, summary, ai_summary, content_md, sort_order FROM entry_translations WHERE entry_id IN (${placeholders}) ORDER BY sort_order ASC, id ASC`,
        )
        .bind(...ids)
        .all<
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
        >();
      const chunkTrByEntry = new Map<number, NonNullable<typeof chunkTrRes.results>>();
      for (const tr of chunkTrRes.results ?? []) {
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

    let momentGlobalIdx = 0;
    for (let momentOffset = 0; ; momentOffset += 100) {
      const momentChunkRes = await db
        .prepare(
          "SELECT id, author_id, content_md, media_json, translations_json, created_at, updated_at FROM moments ORDER BY id ASC LIMIT 100 OFFSET ?",
        )
        .bind(momentOffset)
        .all<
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
        >();
      const momentChunk = momentChunkRes.results ?? [];
      for (const m of momentChunk) {
        const mIdx = momentGlobalIdx++;
        const dir = `moments/${String(m.id ?? mIdx + 1).padStart(4, "0")}`;
        let fileIdx = 0;
        const inlineDedupe = new Map<string, string>();
        const localUrlMap = new Map<string, string>();
        const pendingUrls = new Set<string>();

        const pendingInline: Array<{ path: string; mimeType: string; bytes: Uint8Array }> = [];
        const allocInline = (
          mimeType: string,
          ext: string,
          bytes: Uint8Array,
          dedupeKey: string,
        ) => {
          const existing = inlineDedupe.get(dedupeKey);
          if (existing) return existing;
          fileIdx += 1;
          const filename = `${String(fileIdx).padStart(4, "0")}.${ext}`;
          const rel = `./${filename}`;
          inlineDedupe.set(dedupeKey, rel);
          pendingInline.push({ path: `${dir}/${filename}`, mimeType, bytes });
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
    }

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
