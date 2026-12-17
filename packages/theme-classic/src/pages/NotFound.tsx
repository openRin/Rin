import { buildLocalizedPath } from "@openrin/i18n/routing";
import type { NotFoundPageViewModel, ThemePageProps } from "@openrin/theme-sdk";
import { Column, Text } from "@openrin/ui/ssr";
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
      <div class="classic-404 classic-shadow">
        <Column gap={3} align="center">
          <div class="classic-404-code">404</div>
          <Text as="h1" size="xl" weight="bold">
            {site.t("entry.notFoundTitle")}
          </Text>
          <Text as="p" size="sm" tone="muted">
            {site.t("entry.notFoundDesc")}
          </Text>
          <div style="margin-top: 0.75rem;">
            <a
              href={buildLocalizedPath("/", site.locale, site.defaultLocale)}
              class="classic-pill-btn"
            >
              {site.t("entry.backHome")}
            </a>
          </div>
        </Column>
      </div>
    </BaseLayout>
  );
}
