import type { EntryStatus, EntryType, ImportResultDTO } from "@openrin/blog-core/contracts";
import { SUPPORTED_LOCALES, type SupportedLocale } from "@openrin/contracts";
import { prepInsert, type RinDatabase } from "@openrin/db";
import { extractImageUrlsFromText, type RinArchiveData } from "./archive.ts";
import { rewriteRelativeRefsInText } from "./archive-yaml.ts";
import { normalizeTs, resolveArchiveFeedSlug } from "./importer-archive-utils.ts";
import { toIsoDate } from "./importer-parsers.ts";

export interface PreparedArchiveFeed {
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

export function prepareArchiveEntries(params: {
  archive: RinArchiveData;
  includeEntries: boolean;
  includeComments: boolean;
  existingEntries: Array<{ id: number; slug: string }>;
  locale: SupportedLocale;
  zipPathToUploadedUrl: ReadonlyMap<string, string>;
  urlRewriteMap: ReadonlyMap<string, string>;
  stats: ImportResultDTO;
}): {
  feedsToInsert: PreparedArchiveFeed[];
  feedIdToEntryId: Map<number, number>;
  existingEntryIdBySlug: Map<string, number>;
  preExistingEntryIds: Set<number>;
} {
  const {
    archive,
    includeEntries,
    includeComments,
    existingEntries,
    locale,
    zipPathToUploadedUrl,
    urlRewriteMap,
    stats,
  } = params;

  const feedIdToEntryId = new Map<number, number>();
  const existingEntryIdBySlug = new Map<string, number>();
  const preExistingEntryIds = new Set<number>();
  for (const row of existingEntries) {
    existingEntryIdBySlug.set(row.slug, row.id);
  }

  const feedsToInsert: PreparedArchiveFeed[] = [];
  if (!includeEntries && !includeComments) {
    return { feedsToInsert, feedIdToEntryId, existingEntryIdBySlug, preExistingEntryIds };
  }

  const defaultFeaturesJson = JSON.stringify({
    hasCode: false,
    hasMath: false,
    hasMermaid: false,
    hasImages: false,
  });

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

  return { feedsToInsert, feedIdToEntryId, existingEntryIdBySlug, preExistingEntryIds };
}

export function prepareArchiveMoments(params: {
  db: RinDatabase;
  userId: number;
  archive: RinArchiveData;
  existingMomentRows: Array<{ content_md: string; created_at: string }>;
  zipPathToUploadedUrl: ReadonlyMap<string, string>;
  urlRewriteMap: ReadonlyMap<string, string>;
  stats: ImportResultDTO;
}): D1PreparedStatement[] {
  const { db, userId, archive, existingMomentRows, zipPathToUploadedUrl, urlRewriteMap, stats } =
    params;
  const momentStmts: D1PreparedStatement[] = [];
  if (archive.moments.length === 0) return momentStmts;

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

  return momentStmts;
}
