import { buildLocalizedPath } from "@rin/i18n/routing";
import { RinEmptyState, type TagsPageViewModel, Text, type ThemePageProps } from "@rin/theme-sdk";
import { BaseLayout } from "../layouts/BaseLayout.tsx";

export function Tags({ model, slots, render }: ThemePageProps<TagsPageViewModel>) {
  const { site, tags } = model;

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
      </header>

      {tags.length === 0 ? (
        <RinEmptyState title={site.t("tags.empty")} />
      ) : (
        <div class="classic-tags-card">
          {tags.map((tag) => (
            <a
              href={buildLocalizedPath(`/tags/${tag.slug}`, site.locale, site.defaultLocale)}
              class="classic-tags-row"
            >
              <Text size="md" weight="medium">
                <span class="classic-tag-hash">#</span>
                {tag.name}
              </Text>
              {tag.count !== undefined ? (
                <Text size="xs" tone="muted">
                  {site.t("archive.postCount", { count: tag.count })}
                </Text>
              ) : null}
            </a>
          ))}
        </div>
      )}
    </BaseLayout>
  );
}
