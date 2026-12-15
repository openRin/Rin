import type { SearchPageSlots, SearchPageViewModel, ThemePageProps } from "@rin/theme-sdk";
import { BaseLayout } from "../layouts/BaseLayout.tsx";

export function Search({
  model,
  slots,
  render,
}: ThemePageProps<SearchPageViewModel, SearchPageSlots>) {
  const { site } = model;

  return (
    <BaseLayout
      site={site}
      render={render}
      headerActions={slots.headerActions}
      title={site.t("search.title")}
      description={site.t("search.subtitle")}
    >
      <header class="mb-6">
        <h1 class="text-4xl font-bold text-[var(--classic-text)]">{site.t("search.title")}</h1>
        <p class="mt-2.5 text-sm text-[var(--classic-text-muted)]">{site.t("search.subtitle")}</p>
      </header>

      {slots.searchIsland}
    </BaseLayout>
  );
}
