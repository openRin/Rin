import { buildLocalizedPath } from "@openrin/i18n/routing";
import { cx } from "@openrin/jsx";
import { RinImage, type ThemeSiteViewModel } from "@openrin/theme-sdk";
import { Column, Icon, Row, Text } from "@openrin/ui/ssr";
import { FileText } from "lucide";
import type { EntrySummaryDTO } from "../types.ts";

const MAX_CARD_TAGS = 4;

interface Props {
  entry: EntrySummaryDTO;
  site: ThemeSiteViewModel;
  variant: "default" | "editorial";
  uniformGrid?: boolean;
  reserveCoverSlot?: boolean;
  reserveTagsSlot?: boolean;
}

export function FeedCard({
  entry,
  site,
  variant,
  uniformGrid = false,
  reserveCoverSlot = false,
  reserveTagsSlot = false,
}: Props) {
  const href = buildLocalizedPath(`/post/${entry.slug}`, site.locale, site.defaultLocale);
  const publishedDate = (entry.publishedAt ?? entry.updatedAt).slice(0, 10);
  const updatedDate = entry.updatedAt.slice(0, 10);
  const isEditorial = variant === "editorial";
  const showCover = site.themeSettings.showCoverInList !== false;
  const visibleTags = entry.tags.slice(0, MAX_CARD_TAGS);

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
      ) : showCover && uniformGrid && reserveCoverSlot ? (
        <div class="classic-card-cover-wrap is-placeholder-wrap" aria-hidden="true">
          <div class="classic-card-cover is-placeholder">
            <Icon icon={FileText} size={28} />
          </div>
        </div>
      ) : null}

      <Column gap={2} class={cx("classic-card-body", isEditorial && "is-editorial")}>
        <h2 class="classic-card-title">
          <a href={href} class="classic-card-link">
            {entry.title}
          </a>
        </h2>

        <Row gap={2} align="center" class="classic-card-meta">
          <time datetime={entry.publishedAt ?? entry.updatedAt}>
            {site.t("entry.publishedOn")} {publishedDate}
          </time>
          {updatedDate !== publishedDate ? (
            <time datetime={entry.updatedAt}>
              {site.t("entry.updatedOn")} {updatedDate}
            </time>
          ) : null}
          {entry.pinned ? (
            <Text weight="semibold" tone="accent" class="classic-card-pinned">
              {site.t("entry.pinned")}
            </Text>
          ) : null}
        </Row>

        {entry.summary ? (
          <p class="classic-card-summary">{entry.summary}</p>
        ) : uniformGrid ? (
          <p class="classic-card-summary is-empty" aria-hidden="true" />
        ) : null}

        {visibleTags.length > 0 ? (
          <Row gap={2} align="center" class="classic-card-tags">
            {visibleTags.map((tag) => (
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
        ) : uniformGrid && reserveTagsSlot ? (
          <Row gap={2} align="center" class="classic-card-tags is-empty" aria-hidden="true" />
        ) : null}
      </Column>
    </article>
  );
}
