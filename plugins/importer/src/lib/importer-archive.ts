import {
  captureEntryWrites,
  runEntryWriteWithSchemaFallback,
  type WriteProvenanceLike,
} from "@openrin/blog-core";
import type { ImportResultDTO } from "@openrin/blog-core/contracts";
import { type I18nSettings, SUPPORTED_LOCALES, type SupportedLocale } from "@openrin/contracts";
import { DEFAULT_I18N_SETTINGS, prepareCacheEpochBumpStatement, SETTING_KEYS } from "@openrin/core";
import { batchStatements, prepInsert, prepUpdate, type RinDatabase, sql } from "@openrin/db";
import type { ServerEnv } from "@openrin/server";
import { AppError } from "@openrin/server/errors";
import { enqueueTaskBatch, requireTaskQueue } from "@openrin/server/task-queue";
import { safeJsonParse, slugify } from "@openrin/server/utils";
import { parseRinArchiveZip, type RinArchiveData, type RinArchiveFeed } from "./archive.ts";
import {
  createImportReads,
  importComments,
  parsePositiveFeedId,
  prepareFriends,
  prepareMoments,
} from "./importer-archive-import.ts";
import { createImageImporter, uploadArchiveImages } from "./importer-archive-media.ts";
import {
  buildImportedEntryChildStatements,
  buildImportedEntryFtsStatements,
  runGuardedFtsStatements,
} from "./importer-entries-batch.ts";
import { toIsoDate } from "./importer-parsers.ts";

export { exportRinArchiveStream, exportRinArchiveZip } from "./importer-archive-export.ts";
export { normalizeSiteUrl, normalizeTs, parsePositiveFeedId } from "./importer-archive-import.ts";
export { uploadArchiveImages };

export function parseBoolField(value: unknown, fallback = true): boolean {
  if (value === "false" || value === "0") return false;
  if (value === "true" || value === "1") return true;
  return fallback;
}

function text(raw: unknown) {
  return typeof raw === "string" ? raw : "";
}

export function resolveArchiveFeedSlug(feed: Pick<RinArchiveFeed, "id" | "alias" | "slug">) {
  const feedId = parsePositiveFeedId(feed.id);
  const slug =
    slugify(text(feed.alias), "") || slugify(text(feed.slug), "") || feedId?.toString() || null;
  return { slug, feedId };
}

interface ImportOptions {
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
  writeProvenance?: WriteProvenanceLike;
}

async function readArchive(file: File) {
  try {
    return await parseRinArchiveZip(new Uint8Array(await file.arrayBuffer()));
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError("VALIDATION_ERROR", 400, "importer.invalidZip");
  }
}

async function prepareImport(options: ImportOptions, stats: ImportResultDTO) {
  const { db, env, userId, rawLocale, includeEntries, includeComments } = options;
  const source = await readArchive(options.file);
  const archive: RinArchiveData = {
    ...source,
    feeds: includeEntries ? source.feeds : [],
    moments: options.includeMoments ? source.moments : [],
    friends: options.includeFriends ? source.friends : [],
    comments: includeComments ? source.comments : [],
  };
  // Comment-only imports still need the source feed IDs to match existing slugs.
  const feeds = (includeEntries || includeComments ? source.feeds : []).map((feed) => ({
    feed,
    ...resolveArchiveFeedSlug(feed),
  }));
  const images = createImageImporter({ db, env, userId, stats, archive });
  const explicitLocale = SUPPORTED_LOCALES.find((locale) => locale === rawLocale);
  const keys: string[] = [];
  if (!explicitLocale) keys.push(SETTING_KEYS.I18N_CONFIG);
  if (images.needsStorage) keys.push(SETTING_KEYS.STORAGE_S3);

  const reads = createImportReads(db);
  const settings = reads.selectIn<{ key: string; value_json: string }>(
    keys,
    (list) => sql`SELECT key, value_json FROM site_settings WHERE key IN ${list}`,
  );
  const existingMediaRows = reads.selectIn<{ url: string }>(
    images.originalUrls,
    (list) => sql`SELECT url FROM media_assets WHERE url IN ${list}`,
  );
  const slugs = feeds.map(({ slug }) => slug).filter((slug) => slug !== null);
  const needsAutoSlug = slugs.length !== feeds.length;
  for (const comment of archive.comments) {
    if (typeof comment.entrySlug === "string" && comment.entrySlug) slugs.push(comment.entrySlug);
  }
  type Entry = { id: number; slug: string };
  const entries = needsAutoSlug
    ? reads.select<Entry>([sql`SELECT id, slug FROM entries`])
    : reads.selectIn<Entry>(
        slugs,
        (list) => sql`SELECT id, slug FROM entries WHERE slug IN ${list}`,
      );
  const friends = reads.select<{ site_url: string }>(
    archive.friends.length ? [sql`SELECT site_url FROM friends`] : [],
  );
  const moments = reads.select<{ content_md: string; created_at: string }>(
    archive.moments.length ? [sql`SELECT content_md, created_at FROM moments`] : [],
  );
  const names = archive.comments
    .map((comment) => text(comment.authorUsername).trim())
    .filter(Boolean);
  const users = reads.selectIn<{ id: number; username: string; display_name: string }>(
    names,
    (list) => sql`SELECT id, username, display_name FROM users WHERE username IN ${list}`,
  );
  await reads.run();

  const setting = (key: string) => settings.find((row) => row.key === key)?.value_json;
  const locale =
    explicitLocale ??
    safeJsonParse<I18nSettings>(setting(SETTING_KEYS.I18N_CONFIG), DEFAULT_I18N_SETTINGS)
      .defaultLocale;
  const { mediaInsertStmts, url, markdown } = await images.upload(
    existingMediaRows,
    setting(SETTING_KEYS.STORAGE_S3),
  );
  const context = { db, userId, stats, locale, nowIso: new Date().toISOString(), url, markdown };
  const entryBySlug = new Map(entries.map((entry) => [entry.slug, entry.id]));
  const existingIds = archive.comments.length
    ? slugs.map((slug) => entryBySlug.get(slug)).filter((id) => id !== undefined)
    : [];
  const existing = { friends, moments, comments: { users, existingIds } };
  return { context, archive, feeds, entryBySlug, existing, mediaInsertStmts };
}

type ImportPlan = Awaited<ReturnType<typeof prepareImport>>;

function prepareEntries({ context, feeds, entryBySlug }: ImportPlan, includeEntries: boolean) {
  const { db, stats, nowIso, locale, userId, url, markdown } = context;
  const entryByFeed = new Map<number, number>();
  const reserved = new Set(entryBySlug.keys());
  const pending = [];
  for (const [index, { feed, slug, feedId }] of feeds.entries()) {
    if (slug && reserved.has(slug)) {
      const existing = entryBySlug.get(slug);
      if (feedId !== null && existing !== undefined) entryByFeed.set(feedId, existing);
      if (includeEntries) stats.skipped++;
      continue;
    }
    if (!includeEntries) continue;
    if (slug) reserved.add(slug);

    const status = feed.status ?? (Number(feed.draft) === 1 ? "draft" : "published");
    const listed = feed.listed === undefined || Boolean(Number(feed.listed));
    const created = toIsoDate(text(feed.createdAt)) ?? nowIso;
    const published = feed.publishedAt ? toIsoDate(text(feed.publishedAt)) : created;
    const cover = text(feed.coverImage).trim();
    const row = {
      slug: slug ?? `__pending_${crypto.randomUUID()}`,
      type: feed.type === "page" || feed.type === "post" ? feed.type : listed ? "post" : "page",
      status,
      author_id: userId,
      cover_image: cover ? url(cover, feed.baseDir) : null,
      pinned: Number(feed.pinned) ? 1 : 0,
      listed: Number(listed),
      published_at: status === "published" ? published : null,
      created_at: created,
      updated_at: toIsoDate(text(feed.updatedAt)) ?? nowIso,
    };
    const title = text(feed.title).trim();
    const fallback = `Feed #${index + 1}`;
    const source =
      Array.isArray(feed.translations) && feed.translations.length
        ? feed.translations
        : [
            {
              locale,
              title: title || fallback,
              summary: text(feed.summary),
              aiSummary: typeof feed.aiSummary === "string" ? feed.aiSummary : null,
              contentMd: text(feed.content),
            },
          ];
    const translations = source.map((translation, sortOrder) => ({
      locale: SUPPORTED_LOCALES.includes(translation.locale as SupportedLocale)
        ? translation.locale
        : locale,
      title: translation.title || title || slug || fallback,
      summary: (translation.summary ?? "").trim(),
      aiSummary: translation.aiSummary ?? null,
      contentMd: markdown(translation.contentMd ?? "", feed.baseDir),
      renderedHtml: "",
      plainText: "",
      sortOrder,
    }));
    const tags = Array.isArray(feed.tags) ? feed.tags.map(String).filter(Boolean) : [];
    const statement = prepInsert(db, "entries", row, { returning: true });
    pending.push({ statement, feedId, slug, status, listed, translations, tags });
  }
  return { pending, reserved, entryByFeed };
}

export async function importRinArchive(options: ImportOptions): Promise<ImportResultDTO> {
  const { db, d1, env } = options;
  const stats: ImportResultDTO = {
    importedEntries: 0,
    importedMoments: 0,
    importedFriends: 0,
    importedComments: 0,
    importedMedia: 0,
    skipped: 0,
    errors: [],
  };
  const plan = await prepareImport(options, stats);
  const { context, archive, mediaInsertStmts, entryBySlug, existing } = plan;
  const { nowIso } = context;
  const { pending, reserved, entryByFeed } = prepareEntries(plan, options.includeEntries);
  const friends = prepareFriends(context, archive.friends, existing.friends);
  const moments = prepareMoments(context, archive.moments, existing.moments);
  if (pending.length || moments.length) requireTaskQueue(env);

  const nonEntryRoots = [...mediaInsertStmts, ...friends, ...moments];
  const nonEntryResults = nonEntryRoots.length ? await batchStatements(db, nonEntryRoots, 50) : [];
  const friendRows = nonEntryResults
    .slice(mediaInsertStmts.length, mediaInsertStmts.length + friends.length)
    .map((result) => result.results?.[0] as { id: number; status?: string } | undefined);
  const momentRows = nonEntryResults
    .slice(mediaInsertStmts.length + friends.length)
    .map((result) => result.results?.[0] as { id: number; status?: string } | undefined);
  let publicChange =
    stats.importedMoments > 0 || friendRows.some((row) => row?.status === "approved");
  const tasks: { type: string; data: Record<string, unknown> }[] = [];
  for (const moment of momentRows) {
    if (moment) tasks.push({ type: "moments:compile", data: { momentId: moment.id } });
  }

  const affectedEntryIds: number[] = [];
  const visibleEntryIds: number[] = [];
  const listedEntryIds: number[] = [];
  const finishEntryWrites = captureEntryWrites(options.writeProvenance);
  const ftsStmts: D1PreparedStatement[] = [];
  try {
    const entryResults = pending.length
      ? await runEntryWriteWithSchemaFallback(d1, () =>
          batchStatements(
            db,
            pending.map((entry) => entry.statement),
            50,
          ),
        )
      : [];
    const insertedEntries = entryResults.map(
      (result) => result.results?.[0] as { id: number; status?: string } | undefined,
    );
    const children: D1PreparedStatement[] = [];
    for (const [index, entry] of pending.entries()) {
      const entryId = insertedEntries[index]?.id;
      if (entryId === undefined) continue;
      const { feedId, status, listed, tags, translations } = entry;
      affectedEntryIds.push(entryId);
      if (feedId !== null) entryByFeed.set(feedId, entryId);
      let slug = entry.slug;
      if (slug === null) {
        slug = reserved.has(String(entryId)) ? `post-${entryId}` : String(entryId);
        reserved.add(slug);
        children.push(prepUpdate(db, "entries", { slug }, { id: entryId }));
      }
      entryBySlug.set(slug, entryId);
      stats.importedEntries++;
      if (status === "published") {
        publicChange = true;
        visibleEntryIds.push(entryId);
        if (listed) listedEntryIds.push(entryId);
        ftsStmts.push(...buildImportedEntryFtsStatements({ d1, entryId, status, translations }));
      }
      children.push(
        ...buildImportedEntryChildStatements({
          db,
          d1,
          entryId,
          status,
          tags,
          translations,
          nowIso,
        }),
      );
      for (const { locale } of translations) {
        tasks.push({ type: "entries:compile-translation", data: { entryId, locale } });
      }
    }

    let final = children;
    if (archive.comments.length) {
      const comments = await importComments(context, archive.comments, {
        ...existing.comments,
        entryByFeed,
        entryBySlug,
        children,
      });
      publicChange ||= comments.approved;
      final = comments.updates;
    }
    if (publicChange) final.push(prepareCacheEpochBumpStatement(db, nowIso));
    await batchStatements(db, final, 50);
  } finally {
    finishEntryWrites(affectedEntryIds, visibleEntryIds, listedEntryIds);
  }
  await runGuardedFtsStatements(db, ftsStmts);
  await enqueueTaskBatch(env, tasks);
  if (publicChange) options.onPublicChange?.();
  return stats;
}
