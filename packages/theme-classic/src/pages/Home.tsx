import { buildLocalizedPath } from "@openrin/i18n/routing";
import {
  Column,
  type HomePageViewModel,
  Masonry,
  RinEmptyState,
  Row,
  Spacer,
  Surface,
  Text,
  type ThemePageProps,
} from "@openrin/theme-sdk";
import { FeedCard } from "../components/FeedCard.tsx";
import { getClassicLabels } from "../labels.ts";
import { BaseLayout } from "../layouts/BaseLayout.tsx";

export function Home({ model, slots, render }: ThemePageProps<HomePageViewModel>) {
  const { site, entries, total, page, pageSize } = model;
  const labels = getClassicLabels(site.locale);
  const isMasonry = site.themeSettings.feedLayout === "masonry";
  const cardVariant = site.themeSettings.feedCardVariant === "editorial" ? "editorial" : "default";
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const baseHomeHref = buildLocalizedPath("/", site.locale, site.defaultLocale);
  const prevHref =
    page > 1 ? (page === 2 ? baseHomeHref : `${baseHomeHref}?page=${page - 1}`) : null;
  const nextHref = page < totalPages ? `${baseHomeHref}?page=${page + 1}` : null;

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
            {isMasonry ? (
              <Masonry cols={2}>
                {entries.map((entry) => (
                  <FeedCard entry={entry} site={site} variant={cardVariant} />
                ))}
              </Masonry>
            ) : (
              <Column gap={4}>
                {entries.map((entry) => (
                  <FeedCard entry={entry} site={site} variant={cardVariant} />
                ))}
              </Column>
            )}

            {totalPages > 1 ? (
              <Row
                as="nav"
                gap={3}
                align="center"
                class="classic-pagination"
                aria-label="Pagination"
              >
                {prevHref ? (
                  <a href={prevHref} rel="prev" class="classic-pill-btn">
                    {site.t("entry.prevPage")}
                  </a>
                ) : null}

                <Spacer />
                <Text size="xs" tone="muted">
                  {site.t("entry.pageInfo", { page, totalPages })}
                </Text>
                <Spacer />

                {nextHref ? (
                  <a href={nextHref} rel="next" class="classic-pill-btn">
                    {site.t("entry.nextPage")}
                  </a>
                ) : null}
              </Row>
            ) : null}
          </>
        )}
      </Column>
    </BaseLayout>
  );
}
