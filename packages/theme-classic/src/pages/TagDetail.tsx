import { buildLocalizedPath } from "@openrin/i18n/routing";
import type { ThemePageProps } from "@openrin/theme-sdk";
import { Column, Grid, RinEmptyState, Row } from "@openrin/ui/ssr";
import { FeedCard } from "../components/FeedCard.tsx";
import { BaseLayout } from "../layouts/BaseLayout.tsx";
import type { TagDetailPageViewModel } from "../types.ts";

export function TagDetail({ model, slots, render }: ThemePageProps<TagDetailPageViewModel>) {
  const { site, tagName, entries } = model;
  const title = site.t("tags.detailTitle", { tag: tagName });
  const isGrid = site.themeSettings.feedLayout === "masonry";
  const cardVariant = site.themeSettings.feedCardVariant === "editorial" ? "editorial" : "default";
  const showCover = site.themeSettings.showCoverInList !== false;
  const hasAnyCover = showCover && entries.some((entry) => Boolean(entry.coverImage));
  const hasAnyTags = entries.some((entry) => entry.tags.length > 0);

  return (
    <BaseLayout site={site} render={render} headerActions={slots.headerActions} title={title}>
      <Row as="header" gap={4} align="end" justify="between" wrap class="classic-page-header">
        <div>
          <h1 class="classic-page-title">
            <span style="font-style: italic; opacity: 0.55; margin-right: 0.25rem;">#</span>
            {tagName}
          </h1>
          <p class="classic-page-subtitle">
            {site.t("archive.postCount", { count: entries.length })}
          </p>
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
      ) : isGrid ? (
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
    </BaseLayout>
  );
}
