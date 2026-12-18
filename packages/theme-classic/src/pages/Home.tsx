import { buildLocalizedPath } from "@openrin/i18n/routing";
import { Surface, type ThemePageProps } from "@openrin/theme-sdk";
import { Column, Grid, RinEmptyState, Row, Text } from "@openrin/ui/ssr";
import { FeedCard } from "../components/FeedCard.tsx";
import { getClassicLabels } from "../labels.ts";
import { BaseLayout } from "../layouts/BaseLayout.tsx";
import type { HomePageViewModel } from "../types.ts";

export function Home({ model, slots, render }: ThemePageProps<HomePageViewModel>) {
  const { site, entries, total, page, pageSize } = model;
  const labels = getClassicLabels(site.locale);
  const isGrid = site.themeSettings.feedLayout === "masonry";
  const cardVariant = site.themeSettings.feedCardVariant === "editorial" ? "editorial" : "default";
  const showCover = site.themeSettings.showCoverInList !== false;
  const hasAnyCover = showCover && entries.some((entry) => Boolean(entry.coverImage));
  const hasAnyTags = entries.some((entry) => entry.tags.length > 0);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const pageUrl = (p: number) =>
    buildLocalizedPath(p === 1 ? "/" : `/page/${p}`, site.locale, site.defaultLocale);
  const prevHref = page > 1 ? pageUrl(page - 1) : null;
  const nextHref = page < totalPages ? pageUrl(page + 1) : null;

  return (
    <BaseLayout site={site} render={render} headerActions={slots.headerActions}>
      <Column gap={6}>
        {!site.initialized ? (
          <Surface variant="elevated" padding="sm" class="classic-shadow">
            <Row gap={4} align="center" justify="between" wrap>
              <Text size="sm" weight="semibold">
                {site.t("entry.setupBannerTitle")}
              </Text>
              {site.embeddedAdminEnabled && site.themeSettings.showAdminEntry !== false ? (
                <a href="/admin/setup" class="classic-pill-btn is-sm">
                  {site.t("entry.setupBannerAction")}
                </a>
              ) : null}
            </Row>
          </Surface>
        ) : null}

        <header class="classic-page-header" style="margin-bottom: 0;">
          <h1 class="classic-page-title">{labels.articlesHeading}</h1>
          <p class="classic-page-subtitle">{labels.postCount(total)}</p>
        </header>

        {entries.length === 0 ? (
          <RinEmptyState title={site.t("entry.emptyPosts")} />
        ) : (
          <>
            {isGrid ? (
              <Grid cols={2} gap={5} class="classic-feed-grid">
                {entries.map((entry) => (
                  <FeedCard
                    entry={entry}
                    site={site}
                    variant={cardVariant}
                    reserveCoverSlot={hasAnyCover}
                    reserveTagsSlot={hasAnyTags}
                  />
                ))}
              </Grid>
            ) : (
              <Column gap={4}>
                {entries.map((entry) => (
                  <FeedCard
                    entry={entry}
                    site={site}
                    variant={cardVariant}
                    reserveCoverSlot={hasAnyCover}
                    reserveTagsSlot={hasAnyTags}
                  />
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
