import { buildLocalizedPath } from "@rin/i18n/routing";
import type { NotFoundPageViewModel, ThemePageProps } from "@rin/theme-sdk";
import { BaseLayout } from "../layouts/BaseLayout.tsx";

export function NotFound({ model, slots, render }: ThemePageProps<NotFoundPageViewModel>) {
  const { site } = model;

  return (
    <BaseLayout
      site={site}
      render={render}
      headerActions={slots.headerActions}
      title={site.t("entry.notFoundTitle")}
    >
      <div class="rounded-2xl bg-[var(--classic-surface)] p-10 text-center rin-classic-shadow">
        <div class="text-5xl font-bold text-[var(--classic-theme)]">404</div>
        <h1 class="mt-3 text-2xl font-bold text-[var(--classic-text)]">
          {site.t("entry.notFoundTitle")}
        </h1>
        <p class="mt-2 text-sm text-[var(--classic-text-muted)]">{site.t("entry.notFoundDesc")}</p>
        <div class="mt-6">
          <a
            href={buildLocalizedPath("/", site.locale, site.defaultLocale)}
            class="inline-flex items-center justify-center rounded-full bg-[var(--classic-theme)] hover:bg-[var(--classic-theme-hover)] text-white px-5 py-2 text-sm font-medium transition-colors"
          >
            {site.t("entry.backHome")}
          </a>
        </div>
      </div>
    </BaseLayout>
  );
}
