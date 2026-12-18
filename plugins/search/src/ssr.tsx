/** @jsxImportSource @openrin/jsx */

import type { SsrNode } from "@openrin/jsx";
import { defineSsrPlugin } from "@openrin/plugin-kernel/ssr";
import type { RinTheme, ThemeSiteViewModel } from "@openrin/theme-sdk";
import { Container } from "@openrin/ui/ssr";
import { registerSearchPublicI18n } from "./i18n/public.ts";

registerSearchPublicI18n();

export default defineSsrPlugin({
  id: "search",
  inject: ["ssr"],
  apply(ctx) {
    const ssr = ctx.require("ssr");
    ctx.onDispose(
      ssr.addNavItem(
        (site) => {
          const s = site as unknown as ThemeSiteViewModel;
          return { label: s.t("nav.search"), path: "/search" };
        },
        { order: 80 },
      ),
    );

    ctx.onDispose(
      ssr.addPage({
        id: "search",
        match: (path) => (path === "/search" ? {} : null),
        async load({ url, preloadedSite }) {
          return {
            data: { initialQuery: url.searchParams.get("q") ?? "" },
            site: preloadedSite,
          };
        },
        render({ data, theme, site, render, slots, renderIsland }) {
          const t = theme as unknown as RinTheme;
          const s = site as unknown as ThemeSiteViewModel;
          const d = data as { initialQuery: string };
          const searchIsland = renderIsland({
            name: "Search",
            props: {
              locale: s.locale,
              defaultLocale: s.defaultLocale,
              initialQuery: d.initialQuery,
            },
          });
          if (t.pages.Search) {
            return t.pages.Search({
              model: { site: s, initialQuery: d.initialQuery },
              slots: { ...slots, searchIsland } as never,
              render: render as never,
            });
          }
          const Layout = t.Layout;
          return (
            <Layout
              site={s}
              render={render as never}
              headerActions={slots.headerActions as never}
              title={s.t("nav.search")}
            >
              <Container>{searchIsland as SsrNode}</Container>
            </Layout>
          );
        },
      }),
    );
  },
});
