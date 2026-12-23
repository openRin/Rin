import { formatDateTimeInTz } from "@openrin/blog-core/format-time";
import { resolveEffectiveTimeZone } from "@openrin/contracts/lite";
import { RawHtml } from "@openrin/jsx";
import { buildPaginationHref, RinImage, type ThemePageProps } from "@openrin/theme-sdk";
import { RinEmptyState, Text } from "@openrin/ui/ssr";
import { getClassicLabels } from "../labels.ts";
import { BaseLayout } from "../layouts/BaseLayout.tsx";
import type { MomentsPageViewModel } from "../types.ts";

function mediaGridLayout(count: number): "single" | "two" | "three" {
  if (count <= 1) return "single";
  if (count === 2 || count === 4) return "two";
  return "three";
}

function authorInitial(name: string): string {
  const trimmed = name.trim();
  return trimmed ? trimmed.charAt(0).toUpperCase() : "?";
}

export function Moments({ model, slots, render }: ThemePageProps<MomentsPageViewModel>) {
  const { site, moments, total } = model;
  const timezone = resolveEffectiveTimeZone(
    (site as { timezone?: string }).timezone,
    site.defaultLocale ?? site.locale,
  );
  const page = Math.max(1, model.page ?? 1);
  const pageSize = Math.max(1, model.pageSize ?? 20);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const paginationOpts = {
    basePath: "/moments",
    locale: site.locale,
    defaultLocale: site.defaultLocale,
  };
  const prevHref = page > 1 ? buildPaginationHref(page - 1, paginationOpts) : null;
  const nextHref = page < totalPages ? buildPaginationHref(page + 1, paginationOpts) : null;
  const labels = getClassicLabels(site.locale);

  const hasCode = moments.some((m) => m.renderedHtml.includes("<pre"));
  const hasMath = moments.some(
    (m) => m.renderedHtml.includes("data-rin-math=") || m.renderedHtml.includes('class="katex'),
  );
  const hasMermaid = moments.some((m) => m.renderedHtml.includes('data-language="mermaid"'));
  const hasImages = moments.some((m) => m.media.length > 0 || m.renderedHtml.includes("<img"));
  const hasLive = moments.some((m) => m.renderedHtml.includes('data-rin-live="1"'));
  const needsProseEnhance = hasCode || hasMath || hasMermaid || hasImages || hasLive;

  return (
    <BaseLayout
      site={site}
      render={render}
      headerActions={slots.headerActions}
      title={site.t("moments.title")}
      description={site.t("moments.subtitle")}
    >
      <header class="classic-page-header">
        <h1 class="classic-page-title">{site.t("moments.title")}</h1>
        <p class="classic-page-subtitle">{labels.momentsCount(total)}</p>
      </header>

      {moments.length === 0 ? (
        <RinEmptyState title={site.t("moments.empty")} />
      ) : (
        <section class="classic-moments-feed" aria-label={site.t("moments.title")}>
          {moments.map((moment) => {
            const layout = mediaGridLayout(moment.media.length);
            return (
              <article class="classic-moment-item" data-rin-lightbox-group="">
                <div class="classic-moment-avatar" aria-hidden="true">
                  {moment.authorAvatar ? (
                    <img src={moment.authorAvatar} alt={moment.authorName} loading="lazy" />
                  ) : (
                    <span>{authorInitial(moment.authorName)}</span>
                  )}
                </div>

                <div class="classic-moment-body">
                  <div class="classic-moment-author">{moment.authorName}</div>

                  {moment.renderedHtml.trim() ? (
                    <div
                      class="rin-prose classic-prose classic-moment-prose"
                      data-rin-moment-scope={`m-${moment.id}`}
                    >
                      <RawHtml html={moment.renderedHtml} />
                    </div>
                  ) : null}

                  {moment.media.length > 0 ? (
                    <div class="classic-moment-media-grid" data-layout={layout}>
                      {moment.media.map((url) => {
                        const blurhash =
                          site.blurhashEnabled === false
                            ? undefined
                            : moment.mediaBlurhashes?.[url];
                        return (
                          <div class="classic-moment-media-cell">
                            <RinImage
                              src={url}
                              alt=""
                              size={layout === "single" ? "lg" : "md"}
                              sizes={
                                layout === "single"
                                  ? "(max-width: 640px) 100vw, 256px"
                                  : layout === "two"
                                    ? "(max-width: 640px) 45vw, 144px"
                                    : "(max-width: 640px) 30vw, 128px"
                              }
                              blurhash={blurhash}
                              blurhashMode={
                                blurhash ? (layout === "single" ? "inline" : "cover") : undefined
                              }
                              class="classic-moment-media"
                              data-rin-lightbox-target=""
                            />
                          </div>
                        );
                      })}
                    </div>
                  ) : null}

                  <footer class="classic-moment-footer">
                    <time datetime={moment.createdAt} class="classic-moment-time">
                      {formatDateTimeInTz(moment.createdAt, timezone)}
                    </time>
                  </footer>
                </div>
              </article>
            );
          })}
        </section>
      )}

      {totalPages > 1 ? (
        <nav class="classic-pagination" aria-label="Pagination">
          {prevHref ? (
            <a href={prevHref} rel="prev" class="classic-pill-btn classic-pagination-prev">
              {site.t("entry.prevPage")}
            </a>
          ) : null}

          <Text size="xs" tone="muted" class="classic-pagination-info">
            {site.t("entry.pageInfo", { page, totalPages })}
          </Text>

          {nextHref ? (
            <a href={nextHref} rel="next" class="classic-pill-btn classic-pagination-next">
              {site.t("entry.nextPage")}
            </a>
          ) : null}
        </nav>
      ) : null}

      {needsProseEnhance ? (
        <div
          hidden
          data-rin-prose-enhance=""
          data-copy-label={site.t("entry.copyCode")}
          data-copied-label={site.t("entry.copiedCode")}
          data-has-code={hasCode}
          data-has-math={hasMath}
          data-has-mermaid={hasMermaid}
          data-has-images={hasImages}
          data-has-live={hasLive}
        />
      ) : null}
    </BaseLayout>
  );
}
