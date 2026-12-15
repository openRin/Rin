import { buildLocalizedPath } from "@rin/i18n/routing";
import { RinEmptyState, type TagDetailPageViewModel, type ThemePageProps } from "@rin/theme-sdk";
import { PostCard } from "../components/PostCard.tsx";
import { BaseLayout } from "../layouts/BaseLayout.tsx";

export function TagDetail({ model, slots, render }: ThemePageProps<TagDetailPageViewModel>) {
  const { site, tagName, entries } = model;
  const title = `# ${tagName}`;
  const enableMasonry = site.themeSettings.enableMasonry !== false;

  return (
    <BaseLayout
      site={site}
      render={render}
      headerActions={slots.headerActions}
      title={site.t("tags.detailTitle", { tag: tagName })}
      isFeed={true}
    >
      <header class="shiue-page-heading shiue-page-heading--split">
        <h1>
          <span class="shiue-heading-hash">#</span> {tagName}
        </h1>
        <p>{site.t("archive.postCount", { count: entries.length })}</p>
        <a href={buildLocalizedPath("/tags", site.locale, site.defaultLocale)}>
          {site.t("tags.title")} →
        </a>
      </header>

      {entries.length === 0 ? (
        <RinEmptyState title={site.t("tags.emptyDetail")} />
      ) : (
        <section
          class="shiue-article-list"
          data-shiue-masonry={enableMasonry ? "" : undefined}
          aria-label={title}
        >
          {entries.map((entry, idx) => (
            <PostCard entry={entry} site={site} eager={idx === 0 && Boolean(entry.coverImage)} />
          ))}
        </section>
      )}
    </BaseLayout>
  );
}
