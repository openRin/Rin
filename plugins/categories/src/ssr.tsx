/** @jsxImportSource @openrin/jsx */

import type { EntryType } from "@openrin/blog-core/contracts";
import {
  type FastBatchContributor,
  type FastD1Client,
  fetchPublishedEntriesBatchFast,
} from "@openrin/blog-core/fast-reader";
import type { PublicSiteConfig, SupportedLocale } from "@openrin/contracts/lite";
import { defineSsrPlugin, type SsrRegistryService } from "@openrin/plugin-kernel/ssr";
import { getActiveReadTraceDeps, registerTableProvenance } from "@openrin/server/input-provenance";
import type { RinTheme, ThemeSiteViewModel } from "@openrin/theme-sdk";
import { registerCategoriesPublicI18n } from "./i18n/public.ts";
import { getCategoryAncestors } from "./lib/tree.ts";
import { CATEGORY_RULE } from "./provenance.ts";
import { categoriesEntriesContributor, categoriesEntryContributor } from "./server/contributors.ts";
import {
  findCategoryNodeBySlug,
  loadPublicCategoriesTree,
  loadPublicCategoriesTreeWithSite,
} from "./server/queries.ts";
import {
  type CategoriesIndexData,
  type CategoryDetailData,
  renderCategoriesIndexFallback,
  renderCategoryDetailFallback,
} from "./ssr/fallbacks.tsx";

registerCategoriesPublicI18n();

const CATEGORY_DETAIL_RE = /^\/categories\/([^/]+?)(?:\/page\/([1-9]\d{0,4}))?$/;

interface SsrMediaService {
  fetchVariants: (session: unknown, urls: readonly string[]) => Promise<unknown>;
  fetchMediaMetadata?: (
    session: unknown,
    urls: readonly string[],
  ) => Promise<{ variantsByUrl: unknown; blurhashByUrl: unknown }>;
}

function buildFallbackEntriesContributors(
  ssrMedia: SsrMediaService | undefined,
): FastBatchContributor[] {
  return [
    categoriesEntriesContributor,
    ...(ssrMedia
      ? [
          {
            async afterBatch(
              session: unknown,
              batchCtx: { mediaUrls: readonly string[] },
              state: Record<string, unknown>,
            ) {
              if (ssrMedia.fetchMediaMetadata) {
                const { variantsByUrl, blurhashByUrl } = await ssrMedia.fetchMediaMetadata(
                  session,
                  batchCtx.mediaUrls,
                );
                state.variantsByUrl = variantsByUrl;
                state.blurhashByUrl = blurhashByUrl;
                return;
              }
              state.variantsByUrl = await ssrMedia.fetchVariants(session, batchCtx.mediaUrls);
            },
          } as FastBatchContributor,
        ]
      : []),
  ];
}

export default defineSsrPlugin({
  id: "categories",
  inject: { required: ["ssr"], optional: ["ssrMedia"] },
  apply(ctx) {
    const ssr = ctx.require("ssr") as SsrRegistryService;
    const ssrMedia = ctx.service("ssrMedia") as SsrMediaService | undefined;
    ctx.onDispose(registerTableProvenance(CATEGORY_RULE));

    ctx.onDispose(
      ssr.addNavItem(
        (site) => {
          const s = site as unknown as ThemeSiteViewModel;
          return {
            label: s.t("nav.categories"),
            path: "/categories",
            activePatterns: [/^\/categories\/.+/],
          };
        },
        { order: 12 },
      ),
    );

    ctx.onDispose(
      ssr.extendPageBatch("entries", ({ db, params }) => {
        const session = db as unknown as FastD1Client;
        const type = (params.type ?? "post") as EntryType;
        const categoryIds = Array.isArray(params.categoryIds)
          ? (params.categoryIds as number[])
          : undefined;
        const categorySlug =
          typeof params.categorySlug === "string" ? params.categorySlug : undefined;
        const entryIds = Array.isArray(params.entryIds) ? (params.entryIds as number[]) : undefined;
        const pageSubQuery =
          typeof params.pageSubQuery === "string" ? params.pageSubQuery : undefined;
        const pageBindArgs = Array.isArray(params.pageBindArgs)
          ? (params.pageBindArgs as (string | number)[])
          : undefined;
        const filterPlan = categoriesEntriesContributor.buildFilter?.(session, {
          type,
          categoryIds,
          categorySlug,
        });
        const stmts =
          categoriesEntriesContributor.buildStatements?.(session, {
            type,
            categoryIds,
            categorySlug,
            entryIds,
            pageSubQuery,
            pageBindArgs,
          }) ?? [];
        return {
          filter: filterPlan
            ? {
                whereSql: filterPlan.whereSql,
                whereArgs: filterPlan.whereArgs,
                rtt1Statements: filterPlan.rtt1Statements as never[],
              }
            : null,
          statements: stmts as never[],
          parse(results, state) {
            categoriesEntriesContributor.parseResults?.(
              results as never[],
              0,
              state as never,
              undefined,
              stmts.length,
            );
          },
        };
      }),
    );

    ctx.onDispose(
      ssr.extendPageBatch("entry", ({ db, params }) => {
        const deps = getActiveReadTraceDeps(db);
        const coarse = ["categories:list"].filter((tag) => !deps?.has(tag));
        const subQuery = params.subQuery as string | undefined;
        const bindArgs = params.bindArgs as (string | number)[] | undefined;
        if (!subQuery || !bindArgs) return null;
        const stmts =
          categoriesEntryContributor.buildStatements?.(db as unknown as FastD1Client, {
            type: "post",
            subQuery,
            bindArgs,
          }) ?? [];
        return {
          statements: stmts as never[],
          parse(results, state) {
            if (deps) {
              for (const tag of coarse) deps.delete(tag);
              for (const row of results[0]?.results ?? []) {
                const id = (row as { category_id: number }).category_id;
                if (id) deps.add(`category:${id}`);
              }
            }
            categoriesEntryContributor.parseResults?.(results as never[], 0, state as never);
          },
        };
      }),
    );

    ctx.onDispose(
      ssr.addPage<CategoriesIndexData>({
        id: "categories-index",
        match: (path) => (path === "/categories" ? {} : null),
        async load({ db, preloadedSite, locale }) {
          if (!preloadedSite) {
            const loaded = await loadPublicCategoriesTreeWithSite(
              db as unknown as D1Database,
              locale ?? null,
            );
            return {
              data: { categories: loaded.tree, flatCategories: loaded.flat },
              site: loaded.site as unknown as Record<string, unknown>,
            };
          }
          const siteCfg = preloadedSite as unknown as PublicSiteConfig;
          const { flat, tree } = await loadPublicCategoriesTree(
            db as unknown as D1Database,
            locale ?? null,
            siteCfg.i18n,
          );
          return {
            data: { categories: tree, flatCategories: flat },
            site: preloadedSite,
          };
        },
        render({ data, theme, site, render, slots }) {
          const t = theme as unknown as RinTheme;
          const s = site as unknown as ThemeSiteViewModel;
          if (t.pages.Categories) {
            return t.pages.Categories({
              model: {
                site: s,
                categories: data.categories,
                flatCategories: data.flatCategories,
              },
              slots: slots as never,
              render: render as never,
            });
          }
          return renderCategoriesIndexFallback({ data, theme: t, site: s, render, slots });
        },
      }),
    );

    ctx.onDispose(
      ssr.addPage<CategoryDetailData>({
        id: "category-detail",
        match: (path) => {
          const m = path.match(CATEGORY_DETAIL_RE);
          if (!m?.[1]) return null;
          try {
            return {
              slug: decodeURIComponent(m[1]),
              ...(m[2] ? { page: m[2] } : {}),
            };
          } catch {
            return null;
          }
        },
        async load(matchCtx, params) {
          const slug = params.slug!;
          const preloadedSite = matchCtx.preloadedSite as unknown as PublicSiteConfig | undefined;
          const siteHint = (matchCtx.siteHint ?? matchCtx.preloadedSite) as unknown as
            | PublicSiteConfig
            | undefined;
          const locale = (matchCtx.locale ??
            siteHint?.i18n?.defaultLocale ??
            "zh-CN") as SupportedLocale;

          const rawPage = params.page
            ? Number(params.page)
            : Number(matchCtx.url.searchParams.get("page"));
          const page = Number.isSafeInteger(rawPage) && rawPage > 0 ? rawPage : 1;
          const pageSize = siteHint?.pageSize ?? 10;

          // When invoked through SsrKernel, getBatchContributors("entries") already includes
          // categories, tags, and media contributors — do not duplicate them.
          const contributors: FastBatchContributor[] = matchCtx.getBatchContributors
            ? (matchCtx.getBatchContributors("entries") as FastBatchContributor[])
            : buildFallbackEntriesContributors(ssrMedia);

          const readDeps = getActiveReadTraceDeps(matchCtx.db);
          const coarse = ["tags:list", "entry_tags:list"].filter((tag) => !readDeps?.has(tag));
          const hadEntriesList = readDeps?.has("entries:list") ?? false;
          const [{ flat, tree }, batch] = await Promise.all([
            loadPublicCategoriesTree(matchCtx.db as unknown as D1Database, locale, siteHint?.i18n),
            fetchPublishedEntriesBatchFast(matchCtx.db as unknown as D1Database, {
              type: "post",
              categorySlug: slug,
              preloadedSite,
              contributors,
              pagination: {
                limit: pageSize,
                offset: (page - 1) * pageSize,
                locale,
              },
            }),
          ]);
          const matchedNode = findCategoryNodeBySlug(tree, slug);
          if (!matchedNode) return null;

          const ancestors = getCategoryAncestors(flat, matchedNode.id);
          const children = matchedNode.children ?? [];
          const effectiveLocale = (matchCtx.locale ??
            batch.site.i18n.defaultLocale) as SupportedLocale;
          const { items: entries, total } = batch.mapEntries(effectiveLocale);
          if (readDeps) {
            for (const tag of coarse) readDeps.delete(tag);
            for (const entry of entries) {
              readDeps.add(`entry:${entry.id}`);
              for (const tag of entry.tags) readDeps.add(`tag:${tag.id}`);
            }
            if (!hadEntriesList && total <= pageSize) {
              readDeps.delete("entries:list");
            }
          }

          return {
            data: {
              category: {
                id: matchedNode.id,
                slug: matchedNode.slug,
                name: matchedNode.name,
                description: matchedNode.description,
                parentId: matchedNode.parentId,
                sortOrder: matchedNode.sortOrder,
                postCount: matchedNode.postCount,
              },
              ancestors,
              children,
              entries,
              total,
              page,
              pageSize,
            },
            site: batch.site as unknown as Record<string, unknown>,
          };
        },
        needsEnhancer(data, site) {
          if (site.blurhashEnabled === false) return false;
          return data.entries.some(
            (entry) =>
              Boolean(entry.coverBlurhash) || Boolean(entry.coverImage?.includes("#blurhash=")),
          );
        },
        render({ data, theme, site, render, slots }) {
          const t = theme as unknown as RinTheme;
          const s = site as unknown as ThemeSiteViewModel;
          if (t.pages.CategoryDetail) {
            return t.pages.CategoryDetail({
              model: { site: s, ...data },
              slots: slots as never,
              render: render as never,
            });
          }
          return renderCategoryDetailFallback({ data, theme: t, site: s, render, slots });
        },
      }),
    );
  },
});
