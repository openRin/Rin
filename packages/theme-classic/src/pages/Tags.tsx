import { buildLocalizedPath } from "@openrin/i18n/routing";
import type { ThemePageProps } from "@openrin/theme-sdk";
import { RinEmptyState } from "@openrin/ui/ssr";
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
        <section class="classic-tags-card" aria-label={site.t("tags.title")}>
          <div class="classic-tags-cloud">
            {tags.map((tag) => (
              <a
                href={buildLocalizedPath(`/tags/${tag.slug}`, site.locale, site.defaultLocale)}
                class="classic-tag-chip"
                title={
                  tag.count !== undefined
                    ? `${tag.name} (${site.t("archive.postCount", { count: tag.count })})`
                    : tag.name
                }
              >
                <span class="classic-tag-chip-name">
                  <span class="classic-tag-hash">#</span>
                  {tag.name}
                </span>
                {tag.count !== undefined ? (
                  <span class="classic-tag-chip-count">{tag.count}</span>
                ) : null}
              </a>
            ))}
          </div>
        </section>
      )}
    </BaseLayout>
  );
}
