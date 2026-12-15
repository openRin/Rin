import { buildLocalizedPath } from "@rin/i18n/routing";
import {
  cx,
  RinEmptyState,
  type TagDetailPageViewModel,
  type ThemePageProps,
} from "@rin/theme-sdk";
import { FeedCard } from "../components/FeedCard.tsx";
import { BaseLayout } from "../layouts/BaseLayout.tsx";

export function TagDetail({ model, slots, render }: ThemePageProps<TagDetailPageViewModel>) {
  const { site, tagName, entries } = model;
  const title = site.t("tags.detailTitle", { tag: tagName });
  const isMasonry = site.themeSettings.feedLayout === "masonry";
  const cardVariant = site.themeSettings.feedCardVariant === "editorial" ? "editorial" : "default";

  return (
    <BaseLayout site={site} render={render} headerActions={slots.headerActions} title={title}>
      <header class="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 class="text-4xl font-bold text-[var(--classic-text)]">
            <span class="italic opacity-55 mr-1">#</span>
            {tagName}
          </h1>
          <p class="mt-2.5 text-sm text-[var(--classic-text-muted)]">
            {site.t("archive.postCount", { count: entries.length })}
          </p>
        </div>

        <a
          href={buildLocalizedPath("/tags", site.locale, site.defaultLocale)}
          class="rounded-full bg-[var(--classic-surface)] px-4 py-1.5 text-xs font-medium text-[var(--classic-text)] hover:text-[var(--classic-theme)] transition-colors"
        >
          {site.t("tags.title")}
        </a>
      </header>

      {entries.length === 0 ? (
        <RinEmptyState title={site.t("tags.emptyDetail")} />
      ) : (
        <div
          class={cx(isMasonry ? "columns-1 md:columns-2 gap-5 space-y-5" : "flex flex-col gap-4")}
        >
          {entries.map((entry) => (
            <FeedCard entry={entry} site={site} variant={cardVariant} />
          ))}
        </div>
      )}
    </BaseLayout>
  );
}
