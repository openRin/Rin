import { LOCALE_LABELS } from "@openrin/contracts/lite";
import { buildLocalizedPath } from "@openrin/i18n/routing";
import { RawHtml } from "@openrin/jsx";
import { Avatar, RinImage, type ThemePageProps } from "@openrin/theme-sdk";
import { Column, Icon, Row, Text } from "@openrin/ui/ssr";
import { Sparkles } from "lucide";
import { getClassicLabels } from "../labels.ts";
import { BaseLayout } from "../layouts/BaseLayout.tsx";
import type { EntryPageSlots, EntryPageViewModel } from "../types.ts";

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
  const showCover = site.themeSettings.showCoverInEntry !== false;

  const tocGroups: Array<{ item: (typeof entry.toc)[number]; children: typeof entry.toc }> = [];
  for (const item of entry.toc) {
    if (item.depth <= 2 || tocGroups.length === 0) {
      tocGroups.push({ item, children: [] });
    } else {
      tocGroups[tocGroups.length - 1]!.children.push(item);
    }
  }
  const renderTocItems = () =>
    tocGroups.map((group) =>
      group.children.length > 0 ? (
        <li>
          <details class="classic-toc-group">
            <summary class="classic-toc-summary">
              <a
                href={`#${group.item.id}`}
                class="classic-toc-link"
                style={`padding-left: ${Math.max(0, group.item.depth - 1) * 10}px`}
              >
                {group.item.text}
              </a>
            </summary>
            <Column as="ul" gap={1} class="classic-toc-sublist">
              {group.children.map((child) => (
                <li style={`padding-left: ${Math.max(0, child.depth - 1) * 10}px`}>
                  <a href={`#${child.id}`} class="classic-toc-link">
                    {child.text}
                  </a>
                </li>
              ))}
            </Column>
          </details>
        </li>
      ) : (
        <li style={`padding-left: ${Math.max(0, group.item.depth - 1) * 10}px`}>
          <a href={`#${group.item.id}`} class="classic-toc-link">
            {group.item.text}
          </a>
        </li>
      ),
    );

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
                <Row gap={2} align="center" wrap class="classic-entry-meta">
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
                    {renderTocItems()}
                  </Column>
                </details>
              ) : null}

              {entry.aiSummary && site.modules["ai-summary"] ? (
                <aside class="classic-ai-summary">
                  <Row gap={2} align="center" class="classic-ai-summary-head">
                    <Icon icon={Sparkles} size={15} class="classic-ai-summary-icon" />
                    <span class="classic-ai-summary-title">{site.t("entry.aiSummaryTitle")}</span>
                  </Row>
                  <p class="classic-ai-summary-body">{entry.aiSummary}</p>
                </aside>
              ) : null}

              {showCover && entry.coverImage ? (
                <figure class="classic-entry-cover">
                  <RinImage
                    src={entry.coverImage}
                    alt={entry.title}
                    size="lg"
                    sizes="(max-width: 768px) 100vw, 840px"
                    loading="eager"
                  />
                </figure>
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
                {renderTocItems()}
              </Column>
            </aside>
          ) : null}
        </div>
      </div>
    </BaseLayout>
  );
}
