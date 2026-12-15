import { LOCALE_LABELS } from "@rin/contracts/lite";
import { buildLocalizedPath } from "@rin/i18n/routing";
import {
  type EntryPageSlots,
  type EntryPageViewModel,
  RawHtml,
  type ThemePageProps,
} from "@rin/theme-sdk";
import { getClassicLabels } from "../labels.ts";
import { BaseLayout } from "../layouts/BaseLayout.tsx";

export function Entry({
  model,
  slots,
  render,
}: ThemePageProps<EntryPageViewModel, EntryPageSlots>) {
  const { site, entry } = model;
  const labels = getClassicLabels(site.locale);
  const publishedDate = (entry.publishedAt ?? entry.updatedAt).slice(0, 10);
  const updatedDate = entry.updatedAt.slice(0, 10);
  const hasToc = entry.toc.length > 1;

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
      wideLayout={true}
    >
      <div class="w-full px-4 md:px-0 py-6 rin-classic-show">
        <div class="flex justify-center gap-6 items-start">
          {hasToc ? <div class="hidden xl:block w-64 shrink-0" aria-hidden="true" /> : null}

          <div class="rin-classic-wauto min-w-0">
            <article class="rounded-2xl bg-[var(--classic-surface)] px-6 py-6 sm:px-8 sm:py-8">
              {entry.isFallbackLocale ? (
                <div class="mb-5 rounded-xl bg-[var(--classic-surface-muted)] px-4 py-3 text-xs text-[var(--classic-text-muted)]">
                  {site.t("entry.untranslatedNotice", {
                    requested: LOCALE_LABELS[entry.requestedLocale],
                    resolved: LOCALE_LABELS[entry.locale],
                  })}
                </div>
              ) : null}

              <header>
                <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--classic-text-muted)]">
                  <time datetime={entry.publishedAt ?? entry.updatedAt}>
                    {site.t("entry.publishedOn")} {publishedDate}
                  </time>
                  {updatedDate !== publishedDate ? (
                    <time datetime={entry.updatedAt}>
                      {site.t("entry.updatedOn")} {updatedDate}
                    </time>
                  ) : null}
                  <span>{site.t("entry.readingTime", { minutes: entry.readingTimeMinutes })}</span>
                  {slots.entryMeta}
                </div>

                <h1 class="mt-3 text-2xl sm:text-3xl font-bold leading-tight text-[var(--classic-text)]">
                  {entry.title}
                </h1>
              </header>

              {hasToc ? (
                <details class="lg:hidden mt-5 rounded-xl bg-[var(--classic-surface-muted)] px-4 py-3 text-sm">
                  <summary class="font-medium cursor-pointer text-[var(--classic-text)]">
                    {labels.tocLabel}
                  </summary>
                  <ul class="mt-2.5 space-y-1.5 text-xs">
                    {entry.toc.map((item) => (
                      <li style={`padding-left: ${Math.max(0, item.depth - 1) * 12}px`}>
                        <a href={`#${item.id}`} class="classic-toc-link block py-0.5">
                          {item.text}
                        </a>
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}

              {entry.aiSummary && site.modules["ai-summary"] ? (
                <aside class="mt-5 rounded-xl border border-purple-500/20 bg-gradient-to-r from-purple-500/5 to-blue-500/5 p-4">
                  <div class="text-xs font-semibold text-[var(--classic-theme)] mb-1">
                    {site.t("entry.aiSummaryTitle")}
                  </div>
                  <p class="text-sm leading-relaxed text-[var(--classic-text)]">
                    {entry.aiSummary}
                  </p>
                </aside>
              ) : null}

              {entry.coverImage ? (
                <div class="mt-5 overflow-hidden rounded-xl">
                  <img
                    src={entry.coverImage}
                    alt={entry.title}
                    class="w-full max-h-96 object-cover"
                  />
                </div>
              ) : null}

              <div class="rin-prose rin-classic-prose mt-6">
                <RawHtml html={entry.renderedHtml} />
              </div>

              <footer class="mt-8 pt-6 border-t border-black/10 dark:border-white/10 flex flex-wrap items-center justify-between gap-4">
                <div class="flex flex-wrap gap-x-3 gap-y-1 text-xs text-[var(--classic-text-muted)]">
                  {entry.tags.map((tag) => (
                    <a
                      href={buildLocalizedPath(
                        `/tags/${tag.slug}`,
                        site.locale,
                        site.defaultLocale,
                      )}
                      class="hover:text-[var(--classic-theme)] transition-colors"
                    >
                      <span class="italic opacity-60 mr-0.5">#</span>
                      {tag.name}
                    </a>
                  ))}
                </div>

                <div class="flex items-center gap-2 text-xs text-[var(--classic-text-muted)]">
                  {entry.author.avatarUrl ? (
                    <img
                      src={entry.author.avatarUrl}
                      alt={entry.author.displayName}
                      class="h-7 w-7 rounded-full object-cover border border-black/10 dark:border-white/10"
                    />
                  ) : (
                    <span class="h-7 w-7 rounded-full bg-[var(--classic-surface-muted)] flex items-center justify-center font-semibold text-[var(--classic-text)]">
                      {entry.author.displayName.slice(0, 1).toUpperCase()}
                    </span>
                  )}
                  <span class="font-medium text-[var(--classic-text)]">
                    {entry.author.displayName}
                  </span>
                </div>
              </footer>
            </article>

            {slots.afterContent ? (
              <div class="mt-6 rounded-2xl bg-[var(--classic-surface)] p-6 sm:p-8">
                {slots.afterContent}
              </div>
            ) : null}
          </div>

          {hasToc ? (
            <aside
              class="hidden lg:block w-64 shrink-0 sticky top-24 rounded-2xl bg-[var(--classic-surface)] p-4 rin-classic-shadow classic-desktop-toc"
              aria-label={labels.tocLabel}
            >
              <h2 class="text-xs font-semibold uppercase tracking-wider text-[var(--classic-text-muted)] mb-3">
                {labels.tocLabel}
              </h2>
              <ul class="space-y-1.5 text-xs">
                {entry.toc.map((item) => (
                  <li style={`padding-left: ${Math.max(0, item.depth - 1) * 12}px`}>
                    <a href={`#${item.id}`} class="classic-toc-link block py-0.5 truncate">
                      {item.text}
                    </a>
                  </li>
                ))}
              </ul>
            </aside>
          ) : null}
        </div>
      </div>
    </BaseLayout>
  );
}
