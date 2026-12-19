/** @jsxImportSource @openrin/jsx */

import type {
  CategoryDTO,
  CategorySummaryDTO,
  EntrySummaryDTO,
} from "@openrin/blog-core/contracts";
import { buildLocalizedPath } from "@openrin/i18n/routing";
import type { SsrNode } from "@openrin/jsx";
import type { RinTheme, ThemeSiteViewModel } from "@openrin/theme-sdk";
import { Column, Container, RinEmptyState, Row, Text } from "@openrin/ui/ssr";
import { flattenCategoryTreeWithDepth } from "../lib/tree.ts";

export interface CategoriesIndexData {
  categories: CategoryDTO[];
  flatCategories: CategoryDTO[];
}

export interface CategoryDetailData {
  category: CategoryDTO;
  ancestors: CategorySummaryDTO[];
  children: CategoryDTO[];
  entries: EntrySummaryDTO[];
  total: number;
  page: number;
  pageSize: number;
}

interface FallbackCtx {
  theme: RinTheme;
  site: ThemeSiteViewModel;
  render: unknown;
  slots: Record<string, unknown>;
}

function renderFallbackShell(
  ctx: FallbackCtx,
  title: string,
  description: string | undefined,
  heading: string,
  body: SsrNode,
) {
  const Layout = ctx.theme.Layout;
  return (
    <Layout
      site={ctx.site}
      render={ctx.render as never}
      headerActions={ctx.slots.headerActions as never}
      title={title}
      description={description}
    >
      <Container>
        <Column gap={4}>
          <Text as="h1" size="xl" weight="bold">
            {heading}
          </Text>
          {body}
        </Column>
      </Container>
    </Layout>
  );
}

export function renderCategoriesIndexFallback(params: FallbackCtx & { data: CategoriesIndexData }) {
  const { data, site } = params;
  const flatNodes = flattenCategoryTreeWithDepth(data.categories);
  const title = site.t("categories.title");
  return renderFallbackShell(
    params,
    title,
    site.t("categories.subtitle"),
    title,
    flatNodes.length === 0 ? (
      <RinEmptyState title={site.t("categories.empty")} />
    ) : (
      <Column gap={2}>
        {flatNodes.map(({ category, depth }) => (
          <Row
            key={category.slug}
            gap={2}
            align="center"
            style={depth > 0 ? `padding-left: ${Math.min(depth, 6) * 1.25}rem;` : undefined}
          >
            <a
              href={buildLocalizedPath(
                `/categories/${category.slug}`,
                site.locale,
                site.defaultLocale,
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
    ),
  );
}

export function renderCategoryDetailFallback(params: FallbackCtx & { data: CategoryDetailData }) {
  const { data, site } = params;
  return renderFallbackShell(
    params,
    site.t("categories.detailTitle", { category: data.category.name }),
    data.category.description || undefined,
    data.category.name,
    <>
      {data.category.description ? (
        <Text size="sm" tone="muted">
          {data.category.description}
        </Text>
      ) : null}
      {data.entries.length === 0 ? (
        <RinEmptyState title={site.t("categories.emptyDetail")} />
      ) : (
        <Column gap={2}>
          {data.entries.map((entry) => (
            <a
              key={entry.id}
              href={buildLocalizedPath(
                entry.path ?? `/post/${entry.slug}`,
                site.locale,
                site.defaultLocale,
              )}
            >
              {entry.title}
            </a>
          ))}
        </Column>
      )}
    </>,
  );
}
