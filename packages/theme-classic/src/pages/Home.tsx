import { buildLocalizedPath } from "@rin/i18n/routing";
import { cx, type HomePageViewModel, RinEmptyState, type ThemePageProps } from "@rin/theme-sdk";
import { FeedCard } from "../components/FeedCard.tsx";
import { getClassicLabels } from "../labels.ts";
import { BaseLayout } from "../layouts/BaseLayout.tsx";

export function Home({ model, slots, render }: ThemePageProps<HomePageViewModel>) {
  const { site, entries, total, page, pageSize } = model;
  const labels = getClassicLabels(site.locale);
  const isMasonry = site.themeSettings.feedLayout === "masonry";
  const cardVariant = site.themeSettings.feedCardVariant === "editorial" ? "editorial" : "default";
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const baseHomeHref = buildLocalizedPath("/", site.locale, site.defaultLocale);
  const prevHref =
    page > 1 ? (page === 2 ? baseHomeHref : `${baseHomeHref}?page=${page - 1}`) : null;
  const nextHref = page < totalPages ? `${baseHomeHref}?page=${page + 1}` : null;

  return (
    <BaseLayout site={site} render={render} headerActions={slots.headerActions}>
      {!site.initialized ? (
        <div class="rounded-2xl bg-[var(--classic-surface)] p-4 mb-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4 rin-classic-shadow">
          <span class="text-sm font-semibold text-[var(--classic-text)]">
            {site.t("entry.setupBannerTitle")}
          </span>
          {site.embeddedAdminEnabled ? (
            <a
              href="/admin/setup"
              class="inline-flex items-center justify-center rounded-full bg-[var(--classic-theme)] hover:bg-[var(--classic-theme-hover)] text-white px-4 py-1.5 text-xs font-medium transition-colors"
            >
              {site.t("entry.setupBannerAction")}
            </a>
          ) : null}
        </div>
      ) : null}

      <header class="mb-6">
        <h1 class="text-4xl font-bold text-[var(--classic-text)]">{labels.articlesHeading}</h1>
        <p class="mt-2.5 text-sm text-[var(--classic-text-muted)]">{labels.postCount(total)}</p>
      </header>

      {entries.length === 0 ? (
        <RinEmptyState title={site.t("entry.emptyPosts")} />
      ) : (
        <>
          <div
            class={cx(isMasonry ? "columns-1 md:columns-2 gap-5 space-y-5" : "flex flex-col gap-4")}
          >
            {entries.map((entry) => (
              <FeedCard entry={entry} site={site} variant={cardVariant} />
            ))}
          </div>

          {totalPages > 1 ? (
            <nav class="mt-8 flex items-center gap-3 text-sm" aria-label="Pagination">
              {prevHref ? (
                <a
                  href={prevHref}
                  rel="prev"
                  class="rounded-full bg-[var(--classic-theme)] hover:bg-[var(--classic-theme-hover)] text-white px-5 py-2 font-medium transition-colors"
                >
                  {site.t("entry.prevPage")}
                </a>
              ) : null}

              <span class="flex-1 text-center text-xs text-[var(--classic-text-muted)]">
                {site.t("entry.pageInfo", { page, totalPages })}
              </span>

              {nextHref ? (
                <a
                  href={nextHref}
                  rel="next"
                  class="rounded-full bg-[var(--classic-theme)] hover:bg-[var(--classic-theme-hover)] text-white px-5 py-2 font-medium transition-colors"
                >
                  {site.t("entry.nextPage")}
                </a>
              ) : null}
            </nav>
          ) : null}
        </>
      )}
    </BaseLayout>
  );
}
