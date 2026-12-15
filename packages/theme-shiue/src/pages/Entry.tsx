import { LOCALE_LABELS } from "@rin/contracts/lite";
import { buildLocalizedPath } from "@rin/i18n/routing";
import {
  type EntryPageSlots,
  type EntryPageViewModel,
  RawHtml,
  type ThemePageProps,
} from "@rin/theme-sdk";
import { getShiueLabels } from "../labels.ts";
import { BaseLayout } from "../layouts/BaseLayout.tsx";

export function Entry({
  model,
  slots,
  render,
}: ThemePageProps<EntryPageViewModel, EntryPageSlots>) {
  const { site, entry } = model;
  const labels = getShiueLabels(site.locale);
  const publishedDate = (entry.publishedAt ?? entry.updatedAt).slice(0, 10);
  const updatedDate = entry.updatedAt.slice(0, 10);
  const licenseName =
    typeof site.themeSettings.articleLicense === "string" &&
    site.themeSettings.articleLicense.trim()
      ? site.themeSettings.articleLicense.trim()
      : "CC BY-NC-SA 4.0";
  const licenseUrl =
    typeof site.themeSettings.articleLicenseUrl === "string" &&
    /^https?:\/\//.test(site.themeSettings.articleLicenseUrl.trim())
      ? site.themeSettings.articleLicenseUrl.trim()
      : "https://creativecommons.org/licenses/by-nc-sa/4.0/";

  return (
    <BaseLayout
      site={site}
      render={render}
      headerActions={slots.headerActions}
      title={entry.title}
      description={entry.summary}
      ogImage={entry.coverImage ?? undefined}
      ogType="article"
      hasMath={entry.features.hasMath}
    >
      <div class="shiue-reading-layout">
        <div class="shiue-reading-column">
          <article>
            {entry.isFallbackLocale ? (
              <div class="shiue-ai-callout">
                <p class="text-xs">
                  {site.t("entry.untranslatedNotice", {
                    requested: LOCALE_LABELS[entry.requestedLocale],
                    resolved: LOCALE_LABELS[entry.locale],
                  })}
                </p>
              </div>
            ) : null}

            <header class="shiue-article-heading">
              <div class="shiue-article-meta">
                <time datetime={publishedDate}>
                  {site.t("entry.publishedOn")} {publishedDate}
                </time>
                {updatedDate !== publishedDate ? (
                  <time datetime={updatedDate}>
                    {site.t("entry.updatedOn")} {updatedDate}
                  </time>
                ) : null}
                <span>{site.t("entry.readingTime", { minutes: entry.readingTimeMinutes })}</span>
                {slots.entryMeta}
              </div>

              <h1>{entry.title}</h1>

              {entry.tags.length > 0 ? (
                <div class="shiue-article-tags">
                  {entry.tags.map((tag) => (
                    <a
                      href={buildLocalizedPath(
                        `/tags/${tag.slug}`,
                        site.locale,
                        site.defaultLocale,
                      )}
                    >
                      # {tag.name}
                    </a>
                  ))}
                </div>
              ) : null}
            </header>

            {entry.aiSummary && site.modules["ai-summary"] ? (
              <aside class="shiue-ai-callout">
                <div class="shiue-ai-callout-title">{site.t("entry.aiSummaryTitle")}</div>
                <p class="text-sm">{entry.aiSummary}</p>
              </aside>
            ) : null}

            {entry.toc.length > 1 ? (
              <details class="shiue-mobile-toc">
                <summary>{labels.tocLabel}</summary>
                <nav aria-label={labels.tocLabel}>
                  <ul class="shiue-toc-list">
                    {entry.toc.map((item) => (
                      <li style={`padding-left: ${(item.depth - 1) * 12}px`}>
                        <a href={`#${item.id}`}>{item.text}</a>
                      </li>
                    ))}
                  </ul>
                </nav>
              </details>
            ) : null}

            <div class="rin-prose shiue-prose">
              <RawHtml html={entry.renderedHtml} />
            </div>

            {entry.type === "post" ? (
              <footer class="shiue-article-footer">
                <p>
                  {labels.licenseText(licenseName)}{" "}
                  <a href={licenseUrl} rel="license noopener noreferrer" target="_blank">
                    {licenseName}
                  </a>
                </p>
              </footer>
            ) : null}
          </article>

          {slots.afterContent ? (
            <div class="mt-10 pt-6 border-t border-[var(--shiue-border)]">{slots.afterContent}</div>
          ) : null}
        </div>

        {entry.toc.length > 1 ? (
          <aside class="shiue-desktop-toc" aria-label={labels.tocLabel}>
            <div class="shiue-toc-panel">
              <p aria-hidden="true">{labels.tocShortLabel}</p>
              <nav aria-label={labels.tocLabel}>
                <ul class="shiue-toc-list">
                  {entry.toc.map((item) => (
                    <li style={`padding-left: ${(item.depth - 1) * 10}px`}>
                      <a href={`#${item.id}`}>{item.text}</a>
                    </li>
                  ))}
                </ul>
              </nav>
            </div>
          </aside>
        ) : null}
      </div>
    </BaseLayout>
  );
}
