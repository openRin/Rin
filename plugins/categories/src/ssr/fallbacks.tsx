/** @jsxImportSource @openrin/jsx */

import type {
  CategoryDTO,
  CategorySummaryDTO,
  EntrySummaryDTO,
} from "@openrin/blog-core/contracts";
import { buildLocalizedPath } from "@openrin/i18n/routing";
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

export function renderCategoriesIndexFallback(params: {
  data: CategoriesIndexData;
  theme: RinTheme;
  site: ThemeSiteViewModel;
  render: unknown;
  slots: Record<string, unknown>;
}) {
  const { data, theme, site, render, slots } = params;
  const Layout = theme.Layout;
  const flatNodes = flattenCategoryTreeWithDepth(data.categories);
  return (
    <Layout
      site={site}
      render={render as never}
      headerActions={slots.headerActions as never}
      title={site.t("categories.title")}
      description={site.t("categories.subtitle")}
    >
      <Container>
        <Column gap={4}>
          <Text as="h1" size="xl" weight="bold">
            {site.t("categories.title")}
          </Text>
          {flatNodes.length === 0 ? (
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
          )}
        </Column>
      </Container>
    </Layout>
  );
}

export function renderCategoryDetailFallback(params: {
  data: CategoryDetailData;
  theme: RinTheme;
  site: ThemeSiteViewModel;
  render: unknown;
  slots: Record<string, unknown>;
}) {
  const { data, theme, site, render, slots } = params;
  const Layout = theme.Layout;
  return (
    <Layout
      site={site}
      render={render as never}
      headerActions={slots.headerActions as never}
      title={site.t("categories.detailTitle", { category: data.category.name })}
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
            <RinEmptyState title={site.t("categories.emptyDetail")} />
          ) : (
            <Column gap={2}>
              {data.entries.map((entry) => (
                <a
                  key={entry.id}
                  href={buildLocalizedPath(`/post/${entry.slug}`, site.locale, site.defaultLocale)}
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
}
