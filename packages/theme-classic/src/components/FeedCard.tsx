import { resolveEffectiveTimeZone } from "@openrin/contracts/lite";
import { buildLocalizedPath } from "@openrin/i18n/routing";
import { cx } from "@openrin/jsx";
import { RinImage, type ThemeSiteViewModel } from "@openrin/theme-sdk";
import { Column, Icon, Row, Text } from "@openrin/ui/ssr";
import { Folder, Lock } from "lucide";
import { getClassicLabels } from "../labels.ts";
import { formatDateInTz } from "../lib/format-time.ts";
import type { EntrySummaryDTO } from "../types.ts";

const MAX_CARD_TAGS = 4;
const LONG_COVERLESS_VISUAL_THRESHOLD = 300;

function isWideCharCode(code: number): boolean {
  return (
    (code >= 0x3000 && code <= 0x303f) ||
    (code >= 0x3040 && code <= 0x30ff) ||
    (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0xac00 && code <= 0xd7af) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xff00 && code <= 0xffef)
  );
}

export function isLongCoverlessSummary(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  let visualUnits = 0;
  for (let i = 0; i < trimmed.length; i += 1) {
    visualUnits += isWideCharCode(trimmed.charCodeAt(i)) ? 2 : 1;
    if (visualUnits >= LONG_COVERLESS_VISUAL_THRESHOLD) return true;
  }
  return false;
}

interface Props {
  entry: EntrySummaryDTO;
  site: ThemeSiteViewModel;
  variant: "default" | "editorial";
}

export function FeedCard({ entry, site, variant }: Props) {
  const labels = getClassicLabels(site.locale);
  const href = buildLocalizedPath(
    entry.path ?? `/post/${entry.slug}`,
    site.locale,
    site.defaultLocale,
  );
  const timezone = resolveEffectiveTimeZone(
    (site as { timezone?: string }).timezone,
    site.defaultLocale ?? site.locale,
  );
  const publishedDate = formatDateInTz(entry.publishedAt ?? entry.updatedAt, timezone);
  const updatedDate = formatDateInTz(entry.updatedAt, timezone);
  const isEditorial = variant === "editorial";
  const showCover = site.themeSettings.showCoverInList !== false;
  const hasCover = showCover && Boolean(entry.coverImage);
  const coverBlurhash = site.blurhashEnabled === false ? undefined : entry.coverBlurhash;
  const isLongSummary =
    !hasCover && Boolean(entry.summary) && isLongCoverlessSummary(entry.summary);
  const visibleTags = entry.tags.slice(0, MAX_CARD_TAGS);

  return (
    <article class={cx("classic-card", isEditorial && "is-editorial", !hasCover && "is-coverless")}>
      {hasCover && entry.coverImage ? (
        <a href={href} class="classic-card-cover-wrap" tabindex={-1}>
          <div class="classic-card-cover">
            <RinImage
              src={entry.coverImage}
              alt={entry.title}
              size="md"
              sizes="(max-width: 768px) 100vw, 420px"
              blurhash={coverBlurhash}
              blurhashMode={coverBlurhash ? "cover" : undefined}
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
          {entry.isProtected ? (
            <span class="classic-card-protected">
              <Icon icon={Lock} size={12} />
              <span>{labels.protectedBadge}</span>
            </span>
          ) : null}
        </Row>

        {entry.summary ? (
          <p class="classic-card-summary" data-long-summary={isLongSummary ? "true" : undefined}>
            {entry.summary}
          </p>
        ) : null}

        {entry.category || visibleTags.length > 0 ? (
          <Row gap={2} align="center" class="classic-card-tags">
            {entry.category ? (
              <a
                href={buildLocalizedPath(
                  `/categories/${entry.category.slug}`,
                  site.locale,
                  site.defaultLocale,
                )}
                class="classic-category-badge"
              >
                <Icon icon={Folder} size={12} />
                <span>{entry.category.name}</span>
              </a>
            ) : null}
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
        ) : null}
      </Column>
    </article>
  );
}
