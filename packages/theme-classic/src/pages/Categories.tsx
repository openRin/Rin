import { buildLocalizedPath } from "@openrin/i18n/routing";
import type { ThemePageProps, ThemeSiteViewModel } from "@openrin/theme-sdk";
import { Column, Icon, RinEmptyState, Row, Spacer, Text } from "@openrin/ui/ssr";
import { CornerDownRight, Folder } from "lucide";
import { getClassicLabels } from "../labels.ts";
import { BaseLayout } from "../layouts/BaseLayout.tsx";
import type { CategoriesPageViewModel, CategoryDTO } from "../types.ts";

function countAllNodes(nodes: readonly CategoryDTO[]): number {
  let total = 0;
  for (const node of nodes) {
    total += 1;
    if (node.children?.length) total += countAllNodes(node.children);
  }
  return total;
}

function renderChildNodes(nodes: readonly CategoryDTO[], site: ThemeSiteViewModel, depth: number) {
  return nodes.map((child) => (
    <Column gap={1} class="classic-category-branch">
      <a
        href={buildLocalizedPath(`/categories/${child.slug}`, site.locale, site.defaultLocale)}
        class="classic-category-subrow"
        style={depth > 1 ? `padding-left: ${(depth - 1) * 1.125}rem;` : undefined}
      >
        <Icon icon={CornerDownRight} size={13} class="classic-category-subicon" />
        <Text size="sm" weight="medium">
          {child.name}
        </Text>
        <Spacer />
        <Text size="xs" tone="muted">
          {site.t("archive.postCount", { count: child.postCount })}
        </Text>
      </a>
      {child.children?.length ? renderChildNodes(child.children, site, depth + 1) : null}
    </Column>
  ));
}

export function Categories({ model, slots, render }: ThemePageProps<CategoriesPageViewModel>) {
  const { site, categories, flatCategories } = model;
  const labels = getClassicLabels(site.locale);
  const totalCount = flatCategories ? flatCategories.length : countAllNodes(categories);

  return (
    <BaseLayout
      site={site}
      render={render}
      headerActions={slots.headerActions}
      title={site.t("categories.title")}
      description={site.t("categories.subtitle")}
    >
      <header class="classic-page-header">
        <h1 class="classic-page-title">{site.t("categories.title")}</h1>
        <p class="classic-page-subtitle">{labels.categoriesCount(totalCount)}</p>
      </header>

      {categories.length === 0 ? (
        <RinEmptyState title={site.t("categories.empty")} />
      ) : (
        <Column gap={4}>
          {categories.map((cat) => (
            <section class="classic-category-card">
              <a
                href={buildLocalizedPath(
                  `/categories/${cat.slug}`,
                  site.locale,
                  site.defaultLocale,
                )}
                class="classic-category-head"
              >
                <Row gap={2} align="center">
                  <Icon icon={Folder} size={17} class="classic-category-icon" />
                  <Text as="h2" size="lg" weight="semibold">
                    {cat.name}
                  </Text>
                </Row>
                <Spacer />
                <Text size="sm" tone="muted">
                  {site.t("archive.postCount", { count: cat.postCount })}
                </Text>
              </a>

              {cat.description ? <p class="classic-category-desc">{cat.description}</p> : null}

              {cat.children && cat.children.length > 0 ? (
                <Column gap={1} class="classic-category-children">
                  {renderChildNodes(cat.children, site, 1)}
                </Column>
              ) : null}
            </section>
          ))}
        </Column>
      )}
    </BaseLayout>
  );
}
