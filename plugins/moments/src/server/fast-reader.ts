import {
  appendSiteBatch,
  extractImageUrlsFromHtml,
  parseSiteBatch,
  resolveVariantUrlOrOriginal,
  SITE_BATCH_STMT_COUNT,
} from "@openrin/blog-core";
import type { MomentDTO, MomentTranslationsMap } from "@openrin/blog-core/contracts";
import {
  extractBlurHashFragmentFromUrl,
  lookupBlurHashForUrl,
  type MediaBlurHashLookup,
  type MediaVariantsLookup,
  type PublicSiteConfig,
  rewriteResponsiveImagesInHtml,
  type SupportedLocale,
} from "@openrin/contracts/lite";
import {
  DEFAULT_PUBLIC_SITE_CONFIG,
  type FastD1Client,
  getReadSession,
  isMissingTableError,
  safeJson,
} from "@openrin/core";
import { getActiveReadTraceDeps } from "@openrin/server/input-provenance";

interface RawMomentRow {
  id: number;
  author_id: number;
  content_md: string;
  rendered_html: string;
  media_json: string;
  translations_json: string | null;
  created_at: string;
  updated_at: string;
  display_name: string;
  avatar_url: string | null;
}

export type VariantsFetcher = (
  db: FastD1Client,
  urls: Iterable<string | null | undefined>,
) => Promise<MediaVariantsLookup>;

export type BlurHashesFetcher = (
  db: FastD1Client,
  urls: Iterable<string | null | undefined>,
) => Promise<MediaBlurHashLookup>;

export type MediaMetadataFetcher = (
  db: FastD1Client,
  urls: Iterable<string | null | undefined>,
) => Promise<{ variantsByUrl: MediaVariantsLookup; blurhashByUrl: MediaBlurHashLookup }>;

export async function fetchMomentsPageFast(
  d1: D1Database,
  options?: {
    limit?: number;
    offset?: number;
    preloadedSite?: PublicSiteConfig;
    fetchVariants?: VariantsFetcher | null;
    fetchBlurHashes?: BlurHashesFetcher | null;
    fetchMediaMetadata?: MediaMetadataFetcher | null;
    includeSite?: boolean;
  },
): Promise<{
  site: PublicSiteConfig;
  localizeMoments: (locale?: SupportedLocale) => { items: MomentDTO[]; total: number };
}> {
  const limit = options?.limit ?? 50;
  const offset = options?.offset ?? 0;
  const preloadedSite = options?.preloadedSite;
  const includeSite = options?.includeSite ?? true;
  const needSiteBatch = includeSite && !preloadedSite;
  const session = getReadSession(d1);
  const stmts: D1PreparedStatement[] = [];
  if (needSiteBatch) appendSiteBatch(session, stmts);
  stmts.push(
    session
      .prepare(
        "SELECT m.id, m.author_id, m.content_md, m.rendered_html, m.media_json, m.translations_json, m.created_at, m.updated_at, u.display_name, u.avatar_url FROM moments m INNER JOIN users u ON m.author_id = u.id ORDER BY m.created_at DESC, m.id DESC LIMIT ? OFFSET ?",
      )
      .bind(limit, offset),
    session.prepare("SELECT COUNT(*) AS total FROM moments"),
  );
  try {
    const results = await session.batch(stmts);
    const idx = needSiteBatch ? SITE_BATCH_STMT_COUNT : 0;
    const rawSite =
      preloadedSite ?? (needSiteBatch ? parseSiteBatch(results) : DEFAULT_PUBLIC_SITE_CONFIG);
    const momentRows = (results[idx]?.results ?? []) as RawMomentRow[];
    const countRow = (results[idx + 1]?.results?.[0] ?? null) as { total?: number } | null;
    const total = Number(countRow?.total ?? momentRows.length);

    const deps = getActiveReadTraceDeps(session);
    if (deps) for (const row of momentRows) deps.add(`moment:${row.id}`);
    const parsedMoments = momentRows.map((r) => {
      const translations = safeJson<MomentTranslationsMap>(r.translations_json, {});
      const rawMedia = safeJson<string[]>(r.media_json, []);
      return { r, translations, rawMedia };
    });

    let variantsByUrl: MediaVariantsLookup = new Map();
    let blurhashByUrl: MediaBlurHashLookup = new Map();
    if (options?.fetchMediaMetadata || options?.fetchVariants || options?.fetchBlurHashes) {
      const urls: Array<string | null | undefined> = needSiteBatch
        ? [rawSite.siteAvatar, rawSite.siteFavicon]
        : [];
      for (const { r, translations, rawMedia } of parsedMoments) {
        urls.push(r.avatar_url, ...rawMedia, ...extractImageUrlsFromHtml(r.rendered_html));
        for (const tr of Object.values(translations)) {
          if (tr?.renderedHtml) urls.push(...extractImageUrlsFromHtml(tr.renderedHtml));
        }
      }
      if (options.fetchMediaMetadata) {
        const meta = await options.fetchMediaMetadata(session, urls);
        variantsByUrl = meta.variantsByUrl;
        blurhashByUrl = meta.blurhashByUrl;
      } else {
        const [variants, blurhashes] = await Promise.all([
          options.fetchVariants ? options.fetchVariants(session, urls) : Promise.resolve(new Map()),
          options.fetchBlurHashes
            ? options.fetchBlurHashes(session, urls)
            : Promise.resolve(new Map()),
        ]);
        variantsByUrl = variants;
        blurhashByUrl = blurhashes;
      }
    }
    const site =
      preloadedSite ??
      (needSiteBatch ? parseSiteBatch(results, variantsByUrl) : DEFAULT_PUBLIC_SITE_CONFIG);
    const blurhashEnabled = site.blurhashEnabled !== false;

    return {
      site,
      localizeMoments(locale?: SupportedLocale) {
        const items: MomentDTO[] = parsedMoments.map(({ r, translations, rawMedia }) => {
          const localized = locale ? translations[locale] : undefined;
          const rawHtml = localized?.contentMd ? localized.renderedHtml : r.rendered_html;
          const mediaBlurhashes: Record<string, string> = {};
          const media = rawMedia.map((u) => {
            const resolved = resolveVariantUrlOrOriginal(u, "md", variantsByUrl) ?? u;
            if (blurhashEnabled) {
              const hash =
                lookupBlurHashForUrl(u, blurhashByUrl)?.blurhash?.trim() ||
                extractBlurHashFragmentFromUrl(u)?.blurhash?.trim();
              if (hash) {
                mediaBlurhashes[resolved] = hash;
              }
            }
            return resolved;
          });
          return {
            id: r.id,
            authorId: r.author_id,
            authorName: r.display_name,
            authorAvatar: resolveVariantUrlOrOriginal(r.avatar_url, "xs", variantsByUrl),
            contentMd: localized?.contentMd ? localized.contentMd : r.content_md,
            renderedHtml: rewriteResponsiveImagesInHtml(rawHtml, "md", variantsByUrl, {
              blurhashLookup: blurhashByUrl,
              blurhashEnabled,
            }),
            media,
            ...(Object.keys(mediaBlurhashes).length > 0 ? { mediaBlurhashes } : {}),
            translations,
            createdAt: r.created_at,
            updatedAt: r.updated_at,
          };
        });
        return { items, total };
      },
    };
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
    return {
      site: preloadedSite ?? DEFAULT_PUBLIC_SITE_CONFIG,
      localizeMoments: () => ({ items: [], total: 0 }),
    };
  }
}
