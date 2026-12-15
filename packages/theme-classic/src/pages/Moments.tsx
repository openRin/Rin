import {
  type MomentsPageViewModel,
  RawHtml,
  RinEmptyState,
  type ThemePageProps,
} from "@rin/theme-sdk";
import { BaseLayout } from "../layouts/BaseLayout.tsx";

export function Moments({ model, slots, render }: ThemePageProps<MomentsPageViewModel>) {
  const { site, moments, total } = model;

  return (
    <BaseLayout
      site={site}
      render={render}
      headerActions={slots.headerActions}
      title={site.t("moments.title")}
      description={site.t("moments.subtitle")}
    >
      <header class="mb-6">
        <h1 class="text-4xl font-bold text-[var(--classic-text)]">{site.t("moments.title")}</h1>
        <p class="mt-2.5 text-sm text-[var(--classic-text-muted)]">
          {site.t("moments.subtitle")} · {total}
        </p>
      </header>

      {moments.length === 0 ? (
        <RinEmptyState title={site.t("moments.empty")} />
      ) : (
        <div class="space-y-4">
          {moments.map((moment) => (
            <article class="rounded-2xl bg-[var(--classic-surface)] p-5 sm:p-6">
              <div class="flex items-center gap-3 mb-3">
                {moment.authorAvatar ? (
                  <img
                    src={moment.authorAvatar}
                    alt={moment.authorName}
                    loading="lazy"
                    class="h-9 w-9 rounded-full object-cover border border-black/10 dark:border-white/10 shrink-0"
                  />
                ) : (
                  <span class="h-9 w-9 rounded-full bg-[var(--classic-surface-muted)] flex items-center justify-center text-xs font-semibold text-[var(--classic-text)] shrink-0">
                    {moment.authorName.slice(0, 1).toUpperCase()}
                  </span>
                )}
                <div class="min-w-0">
                  <div class="text-sm font-semibold text-[var(--classic-text)] truncate">
                    {moment.authorName}
                  </div>
                  <time
                    datetime={moment.createdAt}
                    class="block text-xs text-[var(--classic-text-muted)]"
                  >
                    {moment.createdAt.slice(0, 16).replace("T", " ")}
                  </time>
                </div>
              </div>

              <div class="rin-prose rin-classic-prose text-sm">
                <RawHtml html={moment.renderedHtml} />
              </div>

              {moment.media.length > 0 ? (
                <div class="mt-3 grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                  {moment.media.map((url) => (
                    <img
                      src={url}
                      alt=""
                      loading="lazy"
                      class="rounded-xl object-cover aspect-square w-full border border-black/10 dark:border-white/10"
                    />
                  ))}
                </div>
              ) : null}
            </article>
          ))}
        </div>
      )}
    </BaseLayout>
  );
}
