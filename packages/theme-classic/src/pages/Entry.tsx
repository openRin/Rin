import { LOCALE_LABELS } from "@rin/contracts/lite";
import { buildLocalizedPath } from "@rin/i18n/routing";
import {
  Avatar,
  Column,
  type EntryPageSlots,
  type EntryPageViewModel,
  RawHtml,
  Row,
  Text,
  type ThemePageProps,
} from "@rin/theme-sdk";
import { getClassicLabels } from "../labels.ts";
import { BaseLayout } from "../layouts/BaseLayout.tsx";

export function Entry({
  model,
  slots,
  render,
}: ThemePageProps<EntryPageViewModel, EntryPageSlots>) {
  const { site, entry } = model;
  const labels = getClassicLabels(site.locale);
  const publishedDate = (entry.publishedAt ?? entry.updatedAt).slice(0, 10);
  const updatedDate = entry.updatedAt.slice(0, 10);
  const hasToc = entry.toc.length > 1;

  return (
    <BaseLayout
      site={site}
      render={render}
      headerActions={slots.headerActions}
      title={entry.title}
      description={entry.summary}
      ogImage={entry.coverImage ?? undefined}
      ogType="article"
      hasMath={entry.features.hasMath}
      wideLayout={true}
    >
      <div class="classic-page-shell classic-show">
        <div class="classic-entry-layout">
          {hasToc ? <div class="classic-toc-spacer" aria-hidden="true" /> : null}

          <Column gap={6} class="classic-wauto" style="min-width: 0;">
            <article class="classic-entry-article">
              {entry.isFallbackLocale ? (
                <div class="classic-entry-notice">
                  {site.t("entry.untranslatedNotice", {
                    requested: LOCALE_LABELS[entry.requestedLocale],
                    resolved: LOCALE_LABELS[entry.locale],
                  })}
                </div>
              ) : null}

              <header>
                <Row gap={3} align="center" wrap>
                  <Text as="time" size="xs" tone="muted">
                    {site.t("entry.publishedOn")} {publishedDate}
                  </Text>
                  {updatedDate !== publishedDate ? (
                    <Text as="time" size="xs" tone="muted">
                      {site.t("entry.updatedOn")} {updatedDate}
                    </Text>
                  ) : null}
                  <Text size="xs" tone="muted">
                    {site.t("entry.readingTime", { minutes: entry.readingTimeMinutes })}
                  </Text>
                  {slots.entryMeta}
                </Row>

                <h1 class="classic-entry-title">{entry.title}</h1>
              </header>

              {hasToc ? (
                <details class="classic-mobile-toc">
                  <summary>{labels.tocLabel}</summary>
                  <Column as="ul" gap={1} class="classic-toc-list" style="margin-top: 0.625rem;">
                    {entry.toc.map((item) => (
                      <li style={`padding-left: ${Math.max(0, item.depth - 1) * 12}px`}>
                        <a href={`#${item.id}`} class="classic-toc-link">
                          {item.text}
                        </a>
                      </li>
                    ))}
                  </Column>
                </details>
              ) : null}

              {entry.aiSummary && site.modules["ai-summary"] ? (
                <aside class="classic-ai-summary">
                  <Column gap={1}>
                    <Text size="xs" weight="semibold" tone="accent">
                      {site.t("entry.aiSummaryTitle")}
                    </Text>
                    <Text as="p" size="sm">
                      {entry.aiSummary}
                    </Text>
                  </Column>
                </aside>
              ) : null}

              {entry.coverImage ? (
                <div class="classic-entry-cover">
                  <img src={entry.coverImage} alt={entry.title} />
                </div>
              ) : null}

              <div class="rin-prose classic-prose" style="margin-top: 1.5rem;">
                <RawHtml html={entry.renderedHtml} />
              </div>

              <Row
                as="footer"
                gap={4}
                align="center"
                justify="between"
                wrap
                class="classic-entry-footer"
              >
                <Row gap={3} wrap>
                  {entry.tags.map((tag) => (
                    <a
                      href={buildLocalizedPath(
                        `/tags/${tag.slug}`,
                        site.locale,
                        site.defaultLocale,
                      )}
                      class="classic-tag-link"
                    >
                      <Text size="xs" tone="muted">
                        <span class="classic-tag-hash">#</span>
                        {tag.name}
                      </Text>
                    </a>
                  ))}
                </Row>

                <Row gap={2} align="center">
                  <Avatar
                    src={entry.author.avatarUrl}
                    alt={entry.author.displayName}
                    name={entry.author.displayName}
                    size="md"
                  />
                  <Text size="xs" weight="medium">
                    {entry.author.displayName}
                  </Text>
                </Row>
              </Row>
            </article>

            {slots.afterContent ? <div class="classic-panel">{slots.afterContent}</div> : null}
          </Column>

          {hasToc ? (
            <aside class="classic-desktop-toc classic-shadow" aria-label={labels.tocLabel}>
              <Text
                as="h2"
                size="xs"
                weight="semibold"
                tone="muted"
                style="text-transform: uppercase; letter-spacing: 0.05em; margin-bottom: 0.75rem;"
              >
                {labels.tocLabel}
              </Text>
              <Column as="ul" gap={1} class="classic-toc-list">
                {entry.toc.map((item) => (
                  <li style={`padding-left: ${Math.max(0, item.depth - 1) * 12}px`}>
                    <a href={`#${item.id}`} class="classic-toc-link">
                      {item.text}
                    </a>
                  </li>
                ))}
              </Column>
            </aside>
          ) : null}
        </div>
      </div>
    </BaseLayout>
  );
}
