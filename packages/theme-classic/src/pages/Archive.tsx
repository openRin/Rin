import { buildLocalizedPath } from "@rin/i18n/routing";
import { type ArchivePageViewModel, RinEmptyState, type ThemePageProps } from "@rin/theme-sdk";
import { BaseLayout } from "../layouts/BaseLayout.tsx";

export function Archive({ model, slots, render }: ThemePageProps<ArchivePageViewModel>) {
  const { site, groups } = model;
  const totalEntries = groups.reduce((acc, group) => acc + group.entries.length, 0);

  return (
    <BaseLayout
      site={site}
      render={render}
      headerActions={slots.headerActions}
      title={site.t("archive.title")}
      description={site.t("archive.subtitle")}
    >
      <header class="mb-8">
        <h1 class="text-4xl font-bold text-[var(--classic-text)]">{site.t("archive.title")}</h1>
        <p class="mt-2.5 text-sm text-[var(--classic-text-muted)]">
          {site.t("archive.postCount", { count: totalEntries })}
        </p>
      </header>

      {groups.length === 0 ? (
        <RinEmptyState title={site.t("archive.empty")} />
      ) : (
        <div class="space-y-8">
          {groups.map((group) => (
            <section>
              <div class="flex items-baseline gap-3">
                <h2 class="text-2xl font-bold text-[var(--classic-text)]">{group.year}</h2>
                <span class="text-xs text-[var(--classic-text-muted)]">
                  {site.t("archive.postCount", { count: group.entries.length })}
                </span>
              </div>

              <ul class="mt-3 pl-3 sm:pl-6 space-y-2.5 border-l border-black/10 dark:border-white/10">
                {group.entries.map((entry) => {
                  const dateText = (entry.publishedAt ?? entry.updatedAt).slice(5, 10);
                  const href = buildLocalizedPath(
                    `/post/${entry.slug}`,
                    site.locale,
                    site.defaultLocale,
                  );
                  return (
                    <li class="flex items-center gap-3 text-sm">
                      <span class="h-2 w-2 rounded-full bg-[var(--classic-theme)] shrink-0" />
                      <time
                        datetime={entry.publishedAt ?? entry.updatedAt}
                        class="w-12 shrink-0 font-mono text-xs text-[var(--classic-text-muted)]"
                      >
                        {dateText}
                      </time>
                      <a
                        href={href}
                        class="font-medium text-[var(--classic-text)] hover:text-[var(--classic-theme)] transition-colors"
                      >
                        {entry.title}
                      </a>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      )}
    </BaseLayout>
  );
}
