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
      isFeed={true}
    >
      <h1 class="shiue-page-heading">{site.t("search.title")}</h1>

      {slots.searchIsland}
    </BaseLayout>
  );
}
