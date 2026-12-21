import type { ImportResultDTO } from "@openrin/blog-core/contracts";
import { type I18nSettings, SUPPORTED_LOCALES, type SupportedLocale } from "@openrin/contracts";
import { DEFAULT_I18N_SETTINGS, SETTING_KEYS } from "@openrin/core";
import { batchStatements, chunkArray, type RinDatabase } from "@openrin/db";
import type { ServerEnv } from "@openrin/server";
import { AppError } from "@openrin/server/errors";
import { resolveR2Bucket } from "@openrin/server/storage";
import { safeJsonParse } from "@openrin/server/utils";
import { parseRinArchiveZip, type RinArchiveData } from "./archive.ts";
import { prepareArchiveEntries, prepareArchiveMoments } from "./importer-archive-import-content.ts";
import { uploadArchiveImages } from "./importer-archive-import-media.ts";
import { persistArchiveImport } from "./importer-archive-import-persist.ts";
import { prepareArchiveFriends } from "./importer-archive-import-social.ts";
import {
  BATCH_CHUNK_SIZE,
  collectArchiveNeededTargets,
  IN_QUERY_CHUNK_SIZE,
  resolveArchiveFeedSlug,
} from "./importer-archive-utils.ts";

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
  onPublicChange?: () => void;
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
  const preSlices: Record<string, { start: number; count: number }> = {};
  const addPre = (key: string, stmts: D1PreparedStatement[]) => {
    if (stmts.length === 0) return;
    preSlices[key] = { start: preStmts.length, count: stmts.length };
    preStmts.push(...stmts);
  };

  if (needI18n || needS3) {
    const keys = [
      ...(needI18n ? [SETTING_KEYS.I18N_CONFIG] : []),
      ...(needS3 ? [SETTING_KEYS.STORAGE_S3] : []),
    ];
    addPre("settings", [
      db
        .prepare(
          `SELECT key, value_json FROM site_settings WHERE key IN (${keys.map(() => "?").join(", ")})`,
        )
        .bind(...keys),
    ]);
  }
  if (!isV2 && imagesToProcess.length > 0) {
    const originalUrls = [
      ...new Set(imagesToProcess.map((img) => img.originalUrl).filter(Boolean)),
    ];
    if (originalUrls.length > 0) {
      addPre(
        "media",
        chunkArray(originalUrls, IN_QUERY_CHUNK_SIZE).map((chunk) =>
          db
            .prepare(
              `SELECT url FROM media_assets WHERE url IN (${chunk.map(() => "?").join(", ")})`,
            )
            .bind(...chunk),
        ),
      );
    }
  }
  if (needEntriesPre) {
    let hasAutoIdSlug = false;
    const neededSlugs = new Set<string>();
    for (const f of archive.feeds) {
      const { slug } = resolveArchiveFeedSlug(f);
      if (slug === null) hasAutoIdSlug = true;
      else neededSlugs.add(slug);
    }
    if (includeComments) {
      for (const cm of archive.comments) {
        if (typeof cm.entrySlug === "string" && cm.entrySlug) neededSlugs.add(cm.entrySlug);
      }
    }
    if (hasAutoIdSlug) {
      addPre("entries", [db.prepare("SELECT id, slug FROM entries")]);
    } else if (neededSlugs.size > 0) {
      addPre(
        "entries",
        chunkArray([...neededSlugs], IN_QUERY_CHUNK_SIZE).map((chunk) =>
          db
            .prepare(
              `SELECT id, slug FROM entries WHERE slug IN (${chunk.map(() => "?").join(", ")})`,
            )
            .bind(...chunk),
        ),
      );
    }
  }
  if (needFriendsPre) {
    addPre("friends", [db.prepare("SELECT site_url FROM friends")]);
  }
  if (needMomentsPre) {
    addPre("moments", [db.prepare("SELECT content_md, created_at FROM moments")]);
  }
  if (needCommentsUsers) {
    const usernames = [
      ...new Set(
        archive.comments
          .map((cm) => (typeof cm.authorUsername === "string" ? cm.authorUsername.trim() : ""))
          .filter(Boolean),
      ),
    ];
    if (usernames.length > 0) {
      addPre(
        "users",
        chunkArray(usernames, IN_QUERY_CHUNK_SIZE).map((chunk) =>
          db
            .prepare(
              `SELECT id, username, display_name FROM users WHERE username IN (${chunk.map(() => "?").join(", ")})`,
            )
            .bind(...chunk),
        ),
      );
    }
  }

  const preResults =
    preStmts.length > 0 ? await batchStatements(db, preStmts, BATCH_CHUNK_SIZE) : [];
  const readSlice = <T>(key: string): T[] => {
    const slice = preSlices[key];
    if (!slice) return [];
    const rows: T[] = [];
    for (let i = slice.start; i < slice.start + slice.count; i += 1) {
      rows.push(...((preResults[i]?.results ?? []) as T[]));
    }
    return rows;
  };

  const settingsMap = new Map<string, string>();
  for (const r of readSlice<{ key: string; value_json: string }>("settings")) {
    settingsMap.set(r.key, r.value_json);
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
    existingMediaRows: readSlice<{ url: string }>("media"),
    rawS3Json: settingsMap.get(SETTING_KEYS.STORAGE_S3),
    stats,
  });

  const { feedsToInsert, feedIdToEntryId, existingEntryIdBySlug, preExistingEntryIds } =
    prepareArchiveEntries({
      archive,
      includeEntries,
      includeComments,
      existingEntries: readSlice<{ id: number; slug: string }>("entries"),
      locale,
      zipPathToUploadedUrl,
      urlRewriteMap,
      stats,
    });

  const friendStmts = includeFriends
    ? prepareArchiveFriends({
        db,
        archive,
        existingFriendRows: readSlice<{ site_url: string }>("friends"),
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
        existingMomentRows: readSlice<{ content_md: string; created_at: string }>("moments"),
        zipPathToUploadedUrl,
        urlRewriteMap,
        stats,
      })
    : [];

  const persistRes = await persistArchiveImport({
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
    allUsers: readSlice<{ id: number; username: string; display_name: string }>("users"),
    stats,
  });
  if (persistRes.hasPublicChange) {
    params.onPublicChange?.();
  }

  return stats;
}
