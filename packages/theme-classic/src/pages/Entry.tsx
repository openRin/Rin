import { LOCALE_LABELS } from "@rin/contracts/lite";
import { buildLocalizedPath } from "@rin/i18n/routing";
import {
  Avatar,
  Column,
  type EntryPageSlots,
  type EntryPageViewModel,
  Icon,
  RawHtml,
  Row,
  Text,
  type ThemePageProps,
} from "@rin/theme-sdk";
import { Sparkles } from "lucide";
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
                <Row gap={2} align="center" wrap>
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
                      <li style={`padding-left: ${Math.max(0, item.depth - 1) * 10}px`}>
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
                  <Column gap={2}>
                    <Row gap={2} align="center">
                      <Icon icon={Sparkles} size={14} class="rin-text" />
                      <Text size="sm" weight="medium" tone="accent">
                        {site.t("entry.aiSummaryTitle")}
                      </Text>
                    </Row>
                    <Text as="p" size="sm" tone="muted" style="white-space: pre-wrap;">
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

              <div class="rin-prose classic-prose" style="margin-top: 1rem;">
                <RawHtml html={entry.renderedHtml} />
              </div>

              <Column as="footer" gap={2} style="margin-top: 1.5rem;">
                {entry.tags.length > 0 ? (
                  <Row gap={2} wrap>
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
                ) : null}

                <Row gap={2} align="center">
                  <Avatar
                    src={entry.author.avatarUrl}
                    alt={entry.author.displayName}
                    name={entry.author.displayName}
                    size="md"
                  />
                  <Text size="sm" tone="muted" truncate>
                    {entry.author.displayName}
                  </Text>
                </Row>
              </Column>
            </article>

            {slots.afterContent ? <div class="classic-panel">{slots.afterContent}</div> : null}
          </Column>

          {hasToc ? (
            <aside class="classic-desktop-toc" aria-label={labels.tocLabel}>
              <Text as="h2" size="lg" weight="bold" style="margin-bottom: 0.5rem;">
                {labels.tocLabel}
              </Text>
              <Column as="ul" gap={1} class="classic-toc-list">
                {entry.toc.map((item) => (
                  <li style={`padding-left: ${Math.max(0, item.depth - 1) * 10}px`}>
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
