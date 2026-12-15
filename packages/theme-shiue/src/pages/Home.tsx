import { buildLocalizedPath } from "@rin/i18n/routing";
import { type HomePageViewModel, RinEmptyState, type ThemePageProps } from "@rin/theme-sdk";
import { PostCard } from "../components/PostCard.tsx";
import { getShiueLabels } from "../labels.ts";
import { BaseLayout } from "../layouts/BaseLayout.tsx";

export function Home({ model, slots, render }: ThemePageProps<HomePageViewModel>) {
  const { site, entries, total, page, pageSize } = model;
  const labels = getShiueLabels(site.locale);
  const enableMasonry = site.themeSettings.enableMasonry !== false;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const baseHomeHref = buildLocalizedPath("/", site.locale, site.defaultLocale);
  const pageUrl = (p: number) => (p === 1 ? baseHomeHref : `${baseHomeHref}?page=${p}`);
  const pageNumbers = Array.from({ length: totalPages }, (_, idx) => idx + 1);

  return (
    <BaseLayout site={site} render={render} headerActions={slots.headerActions} isFeed={true}>
      {!site.initialized ? (
        <div class="shiue-setup-banner">
          <h2>{site.t("entry.setupBannerTitle")}</h2>
          {site.embeddedAdminEnabled ? (
            <a class="shiue-pill-button" href="/admin/setup">
              {site.t("entry.setupBannerAction")}
            </a>
          ) : null}
        </div>
      ) : null}

      <header class="shiue-page-heading">
        <h1>{labels.articlesHeading}</h1>
        {site.siteDescription ? <p>{site.siteDescription}</p> : null}
      </header>

      {entries.length === 0 ? (
        <RinEmptyState title={site.t("entry.emptyPosts")} />
      ) : (
        <>
          <section
            class="shiue-article-list"
            data-shiue-masonry={enableMasonry ? "" : undefined}
            aria-label={labels.articlesHeading}
          >
            {entries.map((entry, idx) => (
              <PostCard entry={entry} site={site} eager={idx === 0 && Boolean(entry.coverImage)} />
            ))}
          </section>

          {totalPages > 1 ? (
            <nav class="shiue-pagination" aria-label="Pagination">
              {page > 1 ? (
                <a class="shiue-pagination-step" href={pageUrl(page - 1)} rel="prev">
                  ← {site.t("entry.prevPage")}
                </a>
              ) : (
                <span class="shiue-pagination-step" aria-disabled="true">
                  ← {site.t("entry.prevPage")}
                </span>
              )}

              <ol class="shiue-page-numbers">
                {pageNumbers.map((num) => (
                  <li>
                    {num === page ? (
                      <span class="shiue-page-number" aria-current="page">
                        {num}
                      </span>
                    ) : (
                      <a class="shiue-page-number" href={pageUrl(num)}>
                        {num}
                      </a>
                    )}
                  </li>
                ))}
              </ol>

              {page < totalPages ? (
                <a class="shiue-pagination-step" href={pageUrl(page + 1)} rel="next">
                  {site.t("entry.nextPage")} →
                </a>
              ) : (
                <span class="shiue-pagination-step" aria-disabled="true">
                  {site.t("entry.nextPage")} →
                </span>
              )}
            </nav>
          ) : null}
        </>
      )}
    </BaseLayout>
  );
}
