import type { EntrySummaryDTO } from "@openrin/contracts/lite";
import { buildLocalizedPath } from "@openrin/i18n/routing";
import { cx } from "@openrin/jsx";
import { RinImage, type ThemeSiteViewModel } from "@openrin/theme-sdk";
import { Column, Row, Text } from "@openrin/ui/ssr";

interface Props {
  entry: EntrySummaryDTO;
  site: ThemeSiteViewModel;
  variant: "default" | "editorial";
}

export function FeedCard({ entry, site, variant }: Props) {
  const href = buildLocalizedPath(`/post/${entry.slug}`, site.locale, site.defaultLocale);
  const publishedDate = (entry.publishedAt ?? entry.updatedAt).slice(0, 10);
  const updatedDate = entry.updatedAt.slice(0, 10);
  const isEditorial = variant === "editorial";
  const showCover = site.themeSettings.showCoverInList !== false;

  return (
    <article class={cx("classic-card", isEditorial && "is-editorial")}>
      {showCover && entry.coverImage ? (
        <a href={href} class="classic-card-cover-wrap" tabindex={-1}>
          <div class="classic-card-cover">
            <RinImage
              src={entry.coverImage}
              alt={entry.title}
              size="md"
              sizes="(max-width: 768px) 100vw, 420px"
            />
          </div>
        </a>
      ) : null}

      <Column gap={2} class={cx("classic-card-body", isEditorial && "is-editorial")}>
        <h2 class="classic-card-title">
          <a href={href} class="classic-card-link">
            {entry.title}
          </a>
        </h2>

        <Row gap={2} align="center" wrap class="classic-card-meta">
          <time datetime={entry.publishedAt ?? entry.updatedAt}>
            {site.t("entry.publishedOn")} {publishedDate}
          </time>
          {updatedDate !== publishedDate ? (
            <time datetime={entry.updatedAt}>
              {site.t("entry.updatedOn")} {updatedDate}
            </time>
          ) : null}
          {entry.pinned ? (
            <Text weight="semibold" tone="accent" style="font-size: inherit;">
              {site.t("entry.pinned")}
            </Text>
          ) : null}
        </Row>

        {entry.summary ? <p class="classic-card-summary">{entry.summary}</p> : null}

        {entry.tags.length > 0 ? (
          <Row gap={2} wrap style={isEditorial ? "margin-top: 0.5rem;" : "margin-top: 0.25rem;"}>
            {entry.tags.map((tag) => (
              <a
                href={buildLocalizedPath(`/tags/${tag.slug}`, site.locale, site.defaultLocale)}
                class="classic-tag-link"
              >
                <Text size="xs" tone="muted">
                  <span class="classic-tag-hash">#</span>
                  {tag.name}
                </Text>
              </a>
            ))}
          </Row>
        ) : null}
      </Column>
    </article>
  );
}
