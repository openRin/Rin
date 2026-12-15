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
      <header class="shiue-page-heading">
        <h1>{site.t("search.title")}</h1>
      </header>

      {slots.searchIsland}
    </BaseLayout>
  );
}
