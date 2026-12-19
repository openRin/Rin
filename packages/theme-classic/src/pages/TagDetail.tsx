import { buildLocalizedPath } from "@openrin/i18n/routing";
import { buildPaginationHref, type ThemePageProps } from "@openrin/theme-sdk";
import { Column, Grid, RinEmptyState, Row, Text } from "@openrin/ui/ssr";
import { FeedCard } from "../components/FeedCard.tsx";
import { BaseLayout } from "../layouts/BaseLayout.tsx";
import type { TagDetailPageViewModel } from "../types.ts";

export function TagDetail({ model, slots, render }: ThemePageProps<TagDetailPageViewModel>) {
  const { site, tagName, tagSlug, entries } = model;
  const title = site.t("tags.detailTitle", { tag: tagName });
  const isGrid = site.themeSettings.feedLayout === "masonry";
  const cardVariant = site.themeSettings.feedCardVariant === "editorial" ? "editorial" : "default";
  const total = model.total ?? entries.length;
  const page = model.page ?? 1;
  const pageSize = model.pageSize ?? 10;
  const totalPages = Math.max(1, Math.ceil(total / Math.max(1, pageSize)));
  const paginationOpts = {
    basePath: `/tags/${encodeURIComponent(tagSlug)}`,
    locale: site.locale,
    defaultLocale: site.defaultLocale,
  };
  const prevHref = page > 1 ? buildPaginationHref(page - 1, paginationOpts) : null;
  const nextHref = page < totalPages ? buildPaginationHref(page + 1, paginationOpts) : null;

  return (
    <BaseLayout site={site} render={render} headerActions={slots.headerActions} title={title}>
      <Row as="header" gap={4} align="end" justify="between" wrap class="classic-page-header">
        <div>
          <h1 class="classic-page-title">
            <span style="font-style: italic; opacity: 0.55; margin-right: 0.25rem;">#</span>
            {tagName}
          </h1>
          <p class="classic-page-subtitle">{site.t("archive.postCount", { count: total })}</p>
        </div>

        <a
          href={buildLocalizedPath("/tags", site.locale, site.defaultLocale)}
          class="classic-surface-pill"
        >
          {site.t("tags.title")}
        </a>
      </Row>

      {entries.length === 0 ? (
        <RinEmptyState title={site.t("tags.emptyDetail")} />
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
    </BaseLayout>
  );
}
