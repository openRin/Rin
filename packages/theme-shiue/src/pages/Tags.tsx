import { buildLocalizedPath } from "@rin/i18n/routing";
import { RinEmptyState, type TagsPageViewModel, type ThemePageProps } from "@rin/theme-sdk";
import { getShiueLabels } from "../labels.ts";
import { BaseLayout } from "../layouts/BaseLayout.tsx";

export function Tags({ model, slots, render }: ThemePageProps<TagsPageViewModel>) {
  const { site, tags } = model;
  const labels = getShiueLabels(site.locale);

  return (
    <BaseLayout
      site={site}
      render={render}
      headerActions={slots.headerActions}
      title={site.t("tags.title")}
      description={site.t("tags.subtitle")}
    >
      <header class="shiue-page-heading shiue-page-heading--terms">
        <h1>{site.t("tags.title")}</h1>
        <p>{labels.tagsCount(tags.length)}</p>
        <a href={buildLocalizedPath("/archive", site.locale, site.defaultLocale)}>
          {labels.browseTags} →
        </a>
      </header>

      {tags.length === 0 ? (
        <RinEmptyState title={site.t("tags.empty")} />
      ) : (
        <div class="shiue-term-list">
          {tags.map((tag) => (
            <a href={buildLocalizedPath(`/tags/${tag.slug}`, site.locale, site.defaultLocale)}>
              <span>
                <span class="shiue-heading-hash">#</span> {tag.name}
              </span>
              {tag.count !== undefined ? (
                <span class="shiue-term-count">
                  {site.t("archive.postCount", { count: tag.count })}
                </span>
              ) : null}
            </a>
          ))}
        </div>
      )}
    </BaseLayout>
  );
}
