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
      <header class="classic-page-header">
        <h1 class="classic-page-title">{site.t("search.title")}</h1>
        <p class="classic-page-subtitle">{site.t("search.subtitle")}</p>
      </header>

      {slots.searchIsland}
    </BaseLayout>
  );
}
