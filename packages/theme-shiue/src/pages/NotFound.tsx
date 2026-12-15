import { buildLocalizedPath } from "@rin/i18n/routing";
import type { NotFoundPageViewModel, ThemePageProps } from "@rin/theme-sdk";
import { getShiueLabels } from "../labels.ts";
import { BaseLayout } from "../layouts/BaseLayout.tsx";

export function NotFound({ model, slots, render }: ThemePageProps<NotFoundPageViewModel>) {
  const { site } = model;
  const labels = getShiueLabels(site.locale);

  return (
    <BaseLayout
      site={site}
      render={render}
      headerActions={slots.headerActions}
      title={site.t("entry.notFoundTitle")}
    >
      <div class="shiue-not-found">
        <p class="shiue-error-code" aria-hidden="true">
          404
        </p>
        <h1>{site.t("entry.notFoundTitle")}</h1>
        <div class="shiue-not-found-actions">
          <a
            class="shiue-pill-button"
            href={buildLocalizedPath("/", site.locale, site.defaultLocale)}
          >
            {site.t("entry.backHome")}
          </a>
          {site.modules.search ? (
            <a
              class="shiue-not-found-search"
              href={buildLocalizedPath("/search", site.locale, site.defaultLocale)}
            >
              {labels.searchLink}
            </a>
          ) : null}
        </div>
      </div>
    </BaseLayout>
  );
}
