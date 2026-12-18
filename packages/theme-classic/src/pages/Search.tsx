import type { ThemePageProps } from "@openrin/theme-sdk";
import { BaseLayout } from "../layouts/BaseLayout.tsx";
import type { SearchPageSlots, SearchPageViewModel } from "../types.ts";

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
      <h1 class="sr-only">{site.t("search.title")}</h1>

      <div class="classic-search-page">{slots.searchIsland}</div>
    </BaseLayout>
  );
}
