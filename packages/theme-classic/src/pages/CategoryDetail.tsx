import { buildLocalizedPath } from "@openrin/i18n/routing";
import { buildPaginationHref, type ThemePageProps } from "@openrin/theme-sdk";
import { Column, Grid, Icon, RinEmptyState, Row, Text } from "@openrin/ui/ssr";
import { ChevronRight, Folder } from "lucide";
import { FeedCard } from "../components/FeedCard.tsx";
import { BaseLayout } from "../layouts/BaseLayout.tsx";
import type { CategoryDetailPageViewModel } from "../types.ts";

export function CategoryDetail({
  model,
  slots,
  render,
}: ThemePageProps<CategoryDetailPageViewModel>) {
  const { site, category, ancestors, children, entries, total, page, pageSize } = model;
  const title = site.t("categories.detailTitle", { category: category.name });
  const isGrid = site.themeSettings.feedLayout === "masonry";
  const cardVariant = site.themeSettings.feedCardVariant === "editorial" ? "editorial" : "default";
  const totalPages = Math.max(1, Math.ceil(total / Math.max(1, pageSize)));
  const paginationOpts = {
    basePath: `/categories/${category.slug}`,
    locale: site.locale,
    defaultLocale: site.defaultLocale,
  };
  const prevHref = page > 1 ? buildPaginationHref(page - 1, paginationOpts) : null;
  const nextHref = page < totalPages ? buildPaginationHref(page + 1, paginationOpts) : null;

  return (
    <BaseLayout
      site={site}
      render={render}
      headerActions={slots.headerActions}
      title={title}
      description={category.description || undefined}
    >
      <Column gap={5}>
        <nav aria-label="Breadcrumb" class="classic-category-breadcrumb">
          <a
            href={buildLocalizedPath("/categories", site.locale, site.defaultLocale)}
            class="classic-category-crumb"
          >
            {site.t("categories.allCategories")}
          </a>
          {ancestors.map((ancestor) => (
            <>
              <Icon icon={ChevronRight} size={13} class="classic-category-crumb-sep" />
              <a
                href={buildLocalizedPath(
                  `/categories/${ancestor.slug}`,
                  site.locale,
                  site.defaultLocale,
                )}
                class="classic-category-crumb"
              >
                {ancestor.name}
              </a>
            </>
          ))}
          <Icon icon={ChevronRight} size={13} class="classic-category-crumb-sep" />
          <span class="classic-category-crumb-current" aria-current="page">
            {category.name}
          </span>
        </nav>

        <Row
          as="header"
          gap={4}
          align="end"
          justify="between"
          wrap
          class="classic-page-header classic-category-detail-header"
        >
          <div>
            <Row gap={2} align="center">
              <Icon icon={Folder} size={24} class="classic-category-icon" />
              <h1 class="classic-page-title">{category.name}</h1>
            </Row>
            {category.description ? (
              <p class="classic-category-detail-desc">{category.description}</p>
            ) : null}
            <p class="classic-page-subtitle">{site.t("archive.postCount", { count: total })}</p>
          </div>

          <a
            href={buildLocalizedPath("/categories", site.locale, site.defaultLocale)}
            class="classic-surface-pill"
          >
            {site.t("categories.title")}
          </a>
        </Row>

        {children.length > 0 ? (
          <Row gap={2} align="center" wrap class="classic-category-subpills">
            {children.map((child) => (
              <a
                href={buildLocalizedPath(
                  `/categories/${child.slug}`,
                  site.locale,
                  site.defaultLocale,
                )}
                class="classic-surface-pill classic-category-child-pill"
              >
                <Icon icon={Folder} size={13} class="classic-category-icon" />
                <span>{child.name}</span>
                <span class="classic-category-child-count">{child.postCount}</span>
              </a>
            ))}
          </Row>
        ) : null}

        {entries.length === 0 ? (
          <RinEmptyState title={site.t("categories.emptyDetail")} />
        ) : (
          <>
            {isGrid ? (
              <Grid cols={2} gap={5} class="classic-feed-grid">
                {entries.map((entry) => (
                  <FeedCard entry={entry} site={site} variant={cardVariant} />
                ))}
              </Grid>
            ) : (
              <Column gap={4}>
                {entries.map((entry) => (
                  <FeedCard entry={entry} site={site} variant={cardVariant} />
                ))}
              </Column>
            )}

            {totalPages > 1 ? (
              <nav class="classic-pagination" aria-label="Pagination">
                {prevHref ? (
                  <a href={prevHref} rel="prev" class="classic-pill-btn classic-pagination-prev">
                    {site.t("entry.prevPage")}
                  </a>
                ) : null}

                <Text size="xs" tone="muted" class="classic-pagination-info">
                  {site.t("entry.pageInfo", { page, totalPages })}
                </Text>

                {nextHref ? (
                  <a href={nextHref} rel="next" class="classic-pill-btn classic-pagination-next">
                    {site.t("entry.nextPage")}
                  </a>
                ) : null}
              </nav>
            ) : null}
          </>
        )}
      </Column>
    </BaseLayout>
  );
}
