/** @jsxImportSource @openrin/jsx */

import type {
  CategoryDTO,
  CategorySummaryDTO,
  EntrySummaryDTO,
  EntryType,
} from "@openrin/blog-core/contracts";
import {
  type FastBatchContributor,
  type FastD1Client,
  fetchPublishedEntriesBatchFast,
  parseSiteBatch,
  SITE_SQL,
} from "@openrin/blog-core/fast-reader";
import type { PublicSiteConfig, SupportedLocale } from "@openrin/contracts/lite";
import { buildLocalizedPath } from "@openrin/i18n/routing";
import { defineSsrPlugin, type SsrRegistryService } from "@openrin/plugin-kernel/ssr";
import type { RinTheme, ThemeSiteViewModel } from "@openrin/theme-sdk";
import { Column, Container, RinEmptyState, Row, Text } from "@openrin/ui/ssr";
import { registerCategoriesPublicI18n } from "./i18n/public.ts";
import {
  flattenCategoryTreeWithDepth,
  getCategoryAncestors,
  getCategoryDescendantIds,
} from "./lib/tree.ts";
import { categoriesEntriesContributor, categoriesEntryContributor } from "./server/contributors.ts";
import { findCategoryNodeBySlug, loadPublicCategoriesTree } from "./server/queries.ts";

registerCategoriesPublicI18n();

const CATEGORY_DETAIL_RE = /^\/categories\/([^/]+?)(?:\/page\/([1-9]\d{0,4}))?$/;

interface CategoriesIndexData {
  categories: CategoryDTO[];
  flatCategories: CategoryDTO[];
}

interface CategoryDetailData {
  category: CategoryDTO;
  ancestors: CategorySummaryDTO[];
  children: CategoryDTO[];
  entries: EntrySummaryDTO[];
  total: number;
  page: number;
  pageSize: number;
}

export default defineSsrPlugin({
  id: "categories",
  inject: { required: ["ssr"], optional: ["ssrMedia"] },
  apply(ctx) {
    const ssr = ctx.require("ssr") as SsrRegistryService;
    const ssrMedia = ctx.service("ssrMedia") as
      | { fetchVariants: (session: unknown, urls: readonly string[]) => Promise<unknown> }
      | undefined;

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
        const entryIds = Array.isArray(params.entryIds) ? (params.entryIds as number[]) : undefined;
        const filterPlan = categoriesEntriesContributor.buildFilter?.(session, {
          type,
          categoryIds,
        });
        const stmts =
          categoriesEntriesContributor.buildStatements?.(session, {
            type,
            categoryIds,
            entryIds,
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
          let siteRecord = preloadedSite;
          if (!siteRecord) {
            const siteRes = await db.prepare(SITE_SQL).all();
            siteRecord = parseSiteBatch([
              siteRes,
            ] as unknown as D1Result<unknown>[]) as unknown as Record<string, unknown>;
          }
          const { flat, tree } = await loadPublicCategoriesTree(
            db as unknown as D1Database,
            locale ?? null,
          );
          return {
            data: { categories: tree, flatCategories: flat },
            site: siteRecord,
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
          const Layout = t.Layout;
          const flatNodes = flattenCategoryTreeWithDepth(data.categories);
          return (
            <Layout
              site={s}
              render={render as never}
              headerActions={slots.headerActions as never}
              title={s.t("categories.title")}
              description={s.t("categories.subtitle")}
            >
              <Container>
                <Column gap={4}>
                  <Text as="h1" size="xl" weight="bold">
                    {s.t("categories.title")}
                  </Text>
                  {flatNodes.length === 0 ? (
                    <RinEmptyState title={s.t("categories.empty")} />
                  ) : (
                    <Column gap={2}>
                      {flatNodes.map(({ category, depth }) => (
                        <Row
                          key={category.slug}
                          gap={2}
                          align="center"
                          style={depth > 0 ? `padding-left: ${depth * 1.25}rem;` : undefined}
                        >
                          <a
                            href={buildLocalizedPath(
                              `/categories/${category.slug}`,
                              s.locale,
                              s.defaultLocale,
                            )}
                          >
                            {category.name}
                          </a>
                          <Text size="sm" tone="muted">
                            ({category.postCount})
                          </Text>
                        </Row>
                      ))}
                    </Column>
                  )}
                </Column>
              </Container>
            </Layout>
          );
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
          const preloadedSite = (matchCtx.preloadedSite ?? undefined) as unknown as
            | PublicSiteConfig
            | undefined;
          const locale = (matchCtx.locale ??
            preloadedSite?.i18n?.defaultLocale ??
            "zh-CN") as SupportedLocale;

          const { flat, tree } = await loadPublicCategoriesTree(
            matchCtx.db as unknown as D1Database,
            locale,
          );
          const matchedNode = findCategoryNodeBySlug(tree, slug);
          if (!matchedNode) return null;

          const ancestors = getCategoryAncestors(flat, matchedNode.id);
          const children = matchedNode.children ?? [];
          const descendantIds = getCategoryDescendantIds(flat, matchedNode.id);

          const rawPage = params.page
            ? Number(params.page)
            : Number(matchCtx.url.searchParams.get("page"));
          const page = Number.isSafeInteger(rawPage) && rawPage > 0 ? rawPage : 1;
          const pageSize = preloadedSite?.pageSize ?? 10;

          const pageContributors = (matchCtx.getBatchContributors?.("entries") ??
            []) as FastBatchContributor[];
          const contributors: FastBatchContributor[] = [
            ...(pageContributors.includes(categoriesEntriesContributor)
              ? pageContributors
              : [...pageContributors, categoriesEntriesContributor]),
            ...(ssrMedia
              ? [
                  {
                    async afterBatch(
                      session: unknown,
                      batchCtx: { mediaUrls: readonly string[] },
                      state: Record<string, unknown>,
                    ) {
                      state.variantsByUrl = await ssrMedia.fetchVariants(
                        session,
                        batchCtx.mediaUrls,
                      );
                    },
                  } as FastBatchContributor,
                ]
              : []),
          ];

          const batch = await fetchPublishedEntriesBatchFast(matchCtx.db as unknown as D1Database, {
            type: "post",
            categoryIds: descendantIds,
            preloadedSite,
            contributors,
            pagination: {
              limit: pageSize,
              offset: (page - 1) * pageSize,
              locale,
            },
          });
          const effectiveLocale = (matchCtx.locale ??
            batch.site.i18n.defaultLocale) as SupportedLocale;
          const { items: entries, total } = batch.mapEntries(effectiveLocale);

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
          const Layout = t.Layout;
          return (
            <Layout
              site={s}
              render={render as never}
              headerActions={slots.headerActions as never}
              title={s.t("categories.detailTitle", { category: data.category.name })}
              description={data.category.description || undefined}
            >
              <Container>
                <Column gap={4}>
                  <Text as="h1" size="xl" weight="bold">
                    {data.category.name}
                  </Text>
                  {data.category.description ? (
                    <Text size="sm" tone="muted">
                      {data.category.description}
                    </Text>
                  ) : null}
                  {data.entries.length === 0 ? (
                    <RinEmptyState title={s.t("categories.emptyDetail")} />
                  ) : (
                    <Column gap={2}>
                      {data.entries.map((entry) => (
                        <a
                          key={entry.id}
                          href={buildLocalizedPath(
                            `/post/${entry.slug}`,
                            s.locale,
                            s.defaultLocale,
                          )}
                        >
                          {entry.title}
                        </a>
                      ))}
                    </Column>
                  )}
                </Column>
              </Container>
            </Layout>
          );
        },
      }),
    );
  },
});
