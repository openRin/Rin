import { buildLocalizedPath } from "@rin/i18n/routing";
import { type ArchivePageViewModel, RinEmptyState, type ThemePageProps } from "@rin/theme-sdk";
import { BaseLayout } from "../layouts/BaseLayout.tsx";

export function Archive({ model, slots, render }: ThemePageProps<ArchivePageViewModel>) {
  const { site, groups } = model;

  return (
    <BaseLayout
      site={site}
      render={render}
      headerActions={slots.headerActions}
      title={site.t("archive.title")}
      description={site.t("archive.subtitle")}
    >
      <header class="shiue-page-heading">
        <h1>{site.t("archive.title")}</h1>
      </header>

      {groups.length === 0 ? (
        <RinEmptyState title={site.t("archive.empty")} />
      ) : (
        groups.map((group) => (
          <section class="shiue-timeline-year" id={`year-${group.year}`}>
            <h2>
              {group.year}
              <span>{site.t("archive.postCount", { count: group.entries.length })}</span>
            </h2>
            <ul>
              {group.entries.map((entry) => {
                const dateText = (entry.publishedAt ?? entry.updatedAt)
                  .slice(5, 10)
                  .replace("-", "/");
                const href = buildLocalizedPath(
                  `/post/${entry.slug}`,
                  site.locale,
                  site.defaultLocale,
                );
                return (
                  <li>
                    <time datetime={entry.publishedAt ?? entry.updatedAt}>{dateText}</time>
                    <a href={href}>{entry.title}</a>
                  </li>
                );
              })}
            </ul>
          </section>
        ))
      )}
    </BaseLayout>
  );
}
