import { buildLocalizedPath } from "@openrin/i18n/routing";
import type { ThemePageProps } from "@openrin/theme-sdk";
import { Column, RinEmptyState, Row, Text } from "@openrin/ui/ssr";
import { BaseLayout } from "../layouts/BaseLayout.tsx";
import type { ArchivePageViewModel } from "../types.ts";

export function Archive({ model, slots, render }: ThemePageProps<ArchivePageViewModel>) {
  const { site, groups } = model;
  const totalEntries = groups.reduce((acc, group) => acc + group.entries.length, 0);

  return (
    <BaseLayout
      site={site}
      render={render}
      headerActions={slots.headerActions}
      title={site.t("archive.title")}
      description={site.t("archive.subtitle")}
    >
      <header class="classic-page-header">
        <h1 class="classic-page-title">{site.t("archive.title")}</h1>
        <p class="classic-page-subtitle">{site.t("archive.postCount", { count: totalEntries })}</p>
      </header>

      {groups.length === 0 ? (
        <RinEmptyState title={site.t("archive.empty")} />
      ) : (
        <Column gap={6}>
          {groups.map((group) => (
            <section>
              <Row gap={2} align="center">
                <Text as="h2" size="xl" weight="bold">
                  {group.year}
                </Text>
                <Text size="sm" tone="muted">
                  {site.t("archive.postCount", { count: group.entries.length })}
                </Text>
              </Row>

              <Column as="ul" gap={3} class="classic-archive-list">
                {group.entries.map((entry) => {
                  const dateText = (entry.publishedAt ?? entry.updatedAt)
                    .slice(5, 10)
                    .replace("-", "/");
                  const href = buildLocalizedPath(
                    entry.path ?? `/post/${entry.slug}`,
                    site.locale,
                    site.defaultLocale,
                  );
                  return (
                    <Row as="li" gap={4} align="center">
                      <span class="classic-archive-dot" />
                      <time
                        datetime={entry.publishedAt ?? entry.updatedAt}
                        class="classic-archive-date"
                      >
                        {dateText}
                      </time>
                      <a href={href} class="classic-archive-link">
                        <Text size="md">{entry.title}</Text>
                      </a>
                    </Row>
                  );
                })}
              </Column>
            </section>
          ))}
        </Column>
      )}
    </BaseLayout>
  );
}
