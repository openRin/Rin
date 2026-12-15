import { buildLocalizedPath } from "@rin/i18n/routing";
import { RinEmptyState, type TagsPageViewModel, type ThemePageProps } from "@rin/theme-sdk";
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
      <header class="mb-6">
        <h1 class="text-4xl font-bold text-[var(--classic-text)]">{site.t("tags.title")}</h1>
      </header>

      {tags.length === 0 ? (
        <RinEmptyState title={site.t("tags.empty")} />
      ) : (
        <div class="rounded-2xl bg-[var(--classic-surface)] divide-y divide-black/5 dark:divide-white/5 overflow-hidden">
          {tags.map((tag) => (
            <a
              href={buildLocalizedPath(`/tags/${tag.slug}`, site.locale, site.defaultLocale)}
              class="flex items-center justify-between px-5 py-3.5 hover:bg-[var(--classic-surface-muted)] transition-colors group"
            >
              <span class="text-base font-medium text-[var(--classic-text)] group-hover:text-[var(--classic-theme)] transition-colors">
                <span class="italic opacity-60 mr-1">#</span>
                {tag.name}
              </span>
              {tag.count !== undefined ? (
                <span class="text-xs text-[var(--classic-text-muted)]">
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
