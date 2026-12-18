import type { ImportResultDTO } from "@openrin/blog-core/contracts";
import { type I18nSettings, SUPPORTED_LOCALES, type SupportedLocale } from "@openrin/contracts";
import { DEFAULT_I18N_SETTINGS, SETTING_KEYS } from "@openrin/core";
import type { RinDatabase } from "@openrin/db";
import type { ServerEnv } from "@openrin/server";
import { AppError } from "@openrin/server/errors";
import { resolveR2Bucket } from "@openrin/server/storage";
import { safeJsonParse } from "@openrin/server/utils";
import { parseRinArchiveZip, type RinArchiveData } from "./archive.ts";
import { prepareArchiveEntries, prepareArchiveMoments } from "./importer-archive-import-content.ts";
import { uploadArchiveImages } from "./importer-archive-import-media.ts";
import { persistArchiveImport } from "./importer-archive-import-persist.ts";
import { prepareArchiveFriends } from "./importer-archive-import-social.ts";
import { collectArchiveNeededTargets } from "./importer-archive-utils.ts";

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
    if (err instanceof AppError) throw err;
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

  const { urlRewriteMap, zipPathToUploadedUrl, mediaInsertStmts } = await uploadArchiveImages({
    db,
    env,
    userId,
    archive,
    imagesToProcess,
    isV2,
    existingMediaRows: (preIdx.media !== undefined
      ? (preResults[preIdx.media]?.results ?? [])
      : []) as Array<{ url: string }>,
    rawS3Json: settingsMap.get(SETTING_KEYS.STORAGE_S3),
    stats,
  });

  const { feedsToInsert, feedIdToEntryId, existingEntryIdBySlug, preExistingEntryIds } =
    prepareArchiveEntries({
      archive,
      includeEntries,
      includeComments,
      existingEntries: (preIdx.entries !== undefined
        ? (preResults[preIdx.entries]?.results ?? [])
        : []) as Array<{ id: number; slug: string }>,
      locale,
      zipPathToUploadedUrl,
      urlRewriteMap,
      stats,
    });

  const friendStmts = includeFriends
    ? prepareArchiveFriends({
        db,
        archive,
        existingFriendRows: (preIdx.friends !== undefined
          ? (preResults[preIdx.friends]?.results ?? [])
          : []) as Array<{ site_url: string }>,
        zipPathToUploadedUrl,
        urlRewriteMap,
        stats,
      })
    : [];

  const momentStmts = includeMoments
    ? prepareArchiveMoments({
        db,
        userId,
        archive,
        existingMomentRows: (preIdx.moments !== undefined
          ? (preResults[preIdx.moments]?.results ?? [])
          : []) as Array<{ content_md: string; created_at: string }>,
        zipPathToUploadedUrl,
        urlRewriteMap,
        stats,
      })
    : [];

  await persistArchiveImport({
    db,
    d1,
    env,
    userId,
    archive,
    mediaInsertStmts,
    feedsToInsert,
    friendStmts,
    momentStmts,
    feedIdToEntryId,
    existingEntryIdBySlug,
    preExistingEntryIds,
    includeComments,
    allUsers: (preIdx.users !== undefined
      ? (preResults[preIdx.users]?.results ?? [])
      : []) as Array<{ id: number; username: string; display_name: string }>,
    stats,
  });

  return stats;
}
