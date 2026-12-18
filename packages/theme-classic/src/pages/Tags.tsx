import { buildLocalizedPath } from "@openrin/i18n/routing";
import type { ThemePageProps } from "@openrin/theme-sdk";
import { Column, RinEmptyState, Spacer, Text } from "@openrin/ui/ssr";
import { getClassicLabels } from "../labels.ts";
import { BaseLayout } from "../layouts/BaseLayout.tsx";
import type { TagsPageViewModel } from "../types.ts";

export function Tags({ model, slots, render }: ThemePageProps<TagsPageViewModel>) {
  const { site, tags } = model;
  const labels = getClassicLabels(site.locale);

  return (
    <BaseLayout
      site={site}
      render={render}
      headerActions={slots.headerActions}
      title={site.t("tags.title")}
      description={site.t("tags.subtitle")}
    >
      <header class="classic-page-header">
        <h1 class="classic-page-title">{site.t("tags.title")}</h1>
        <p class="classic-page-subtitle">{labels.tagsCount(tags.length)}</p>
      </header>

      {tags.length === 0 ? (
        <RinEmptyState title={site.t("tags.empty")} />
      ) : (
        <Column gap={1}>
          {tags.map((tag) => (
            <a
              href={buildLocalizedPath(`/tags/${tag.slug}`, site.locale, site.defaultLocale)}
              class="classic-tags-row"
            >
              <Text size="md">
                <span class="classic-tag-hash">#</span>
                {tag.name}
              </Text>
              <Spacer />
              {tag.count !== undefined ? (
                <Text size="sm" tone="muted">
                  {site.t("archive.postCount", { count: tag.count })}
                </Text>
              ) : null}
            </a>
          ))}
        </Column>
      )}
    </BaseLayout>
  );
}
