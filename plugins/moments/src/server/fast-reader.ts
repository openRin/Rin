import {
  appendSiteBatch,
  extractImageUrlsFromHtml,
  parseSiteBatch,
  resolveVariantUrlOrOriginal,
  SITE_BATCH_STMT_COUNT,
} from "@openrin/blog-core";
import type { MomentDTO, MomentTranslationsMap } from "@openrin/blog-core/contracts";
import {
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

export async function fetchMomentsPageFast(
  d1: D1Database,
  options?: {
    limit?: number;
    offset?: number;
    preloadedSite?: PublicSiteConfig;
    fetchVariants?: VariantsFetcher | null;
  },
): Promise<{
  site: PublicSiteConfig;
  localizeMoments: (locale?: SupportedLocale) => { items: MomentDTO[]; total: number };
}> {
  const limit = options?.limit ?? 50;
  const offset = options?.offset ?? 0;
  const preloadedSite = options?.preloadedSite;
  const session = getReadSession(d1);
  const stmts: D1PreparedStatement[] = [];
  if (!preloadedSite) appendSiteBatch(session, stmts);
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
    const idx = preloadedSite ? 0 : SITE_BATCH_STMT_COUNT;
    const rawSite = preloadedSite ?? parseSiteBatch(results);
    const momentRows = (results[idx]?.results ?? []) as RawMomentRow[];
    const countRow = (results[idx + 1]?.results?.[0] ?? null) as { total?: number } | null;
    const total = Number(countRow?.total ?? momentRows.length);

    const parsedMoments = momentRows.map((r) => {
      const translations = safeJson<MomentTranslationsMap>(r.translations_json, {});
      const rawMedia = safeJson<string[]>(r.media_json, []);
      return { r, translations, rawMedia };
    });

    let variantsByUrl: MediaVariantsLookup = new Map();
    if (options?.fetchVariants) {
      const urls: Array<string | null | undefined> = preloadedSite
        ? []
        : [rawSite.siteAvatar, rawSite.siteFavicon];
      for (const { r, translations, rawMedia } of parsedMoments) {
        urls.push(r.avatar_url, ...rawMedia, ...extractImageUrlsFromHtml(r.rendered_html));
        for (const tr of Object.values(translations)) {
          if (tr?.renderedHtml) urls.push(...extractImageUrlsFromHtml(tr.renderedHtml));
        }
      }
      variantsByUrl = await options.fetchVariants(session, urls);
    }
    const site = preloadedSite ?? parseSiteBatch(results, variantsByUrl);

    return {
      site,
      localizeMoments(locale?: SupportedLocale) {
        const items: MomentDTO[] = parsedMoments.map(({ r, translations, rawMedia }) => {
          const localized = locale ? translations[locale] : undefined;
          const rawHtml = localized?.contentMd ? localized.renderedHtml : r.rendered_html;
          return {
            id: r.id,
            authorId: r.author_id,
            authorName: r.display_name,
            authorAvatar: resolveVariantUrlOrOriginal(r.avatar_url, "xs", variantsByUrl),
            contentMd: localized?.contentMd ? localized.contentMd : r.content_md,
            renderedHtml: rewriteResponsiveImagesInHtml(rawHtml, "md", variantsByUrl),
            media: rawMedia.map((u) => resolveVariantUrlOrOriginal(u, "md", variantsByUrl) ?? u),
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
