import type { EntrySummaryDTO } from "@rin/contracts/lite";
import { buildLocalizedPath } from "@rin/i18n/routing";
import { Column, cx, Row, Text, type ThemeSiteViewModel } from "@rin/theme-sdk";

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

  return (
    <article class={cx("classic-card", isEditorial && "is-editorial")}>
      {entry.coverImage ? (
        <a href={href} class="classic-card-cover">
          <img src={entry.coverImage} alt={entry.title} loading="lazy" decoding="async" />
        </a>
      ) : null}

      <Column gap={2} class={cx("classic-card-body", isEditorial && "is-editorial")}>
        <h2 class="classic-card-title">
          <a href={href}>{entry.title}</a>
        </h2>

        <Row gap={3} align="center" wrap>
          <Text as="time" size="xs" tone="muted">
            {site.t("entry.publishedOn")} {publishedDate}
          </Text>
          {updatedDate !== publishedDate ? (
            <Text as="time" size="xs" tone="muted">
              {site.t("entry.updatedOn")} {updatedDate}
            </Text>
          ) : null}
          {entry.pinned ? (
            <Text size="xs" weight="semibold" tone="accent">
              {site.t("entry.pinned")}
            </Text>
          ) : null}
        </Row>

        {entry.summary ? <p class="classic-card-summary">{entry.summary}</p> : null}

        {entry.tags.length > 0 ? (
          <Row gap={3} wrap>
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
