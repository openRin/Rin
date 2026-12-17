/** @jsxImportSource @openrin/theme-sdk */
import type { MediaVariantsLookup } from "@openrin/contracts/lite";
import { defineSsrPlugin } from "@openrin/plugin-kernel/ssr";
import {
  Column,
  Container,
  type RinTheme,
  raw,
  Text,
  type ThemeSiteViewModel,
} from "@openrin/theme-sdk";
import { fetchMomentsPageFast } from "./fast-reader.ts";

export const momentsSsrPlugin = defineSsrPlugin({
  id: "moments",
  inject: { required: ["ssr"], optional: ["ssrMedia"] },
  apply(ctx) {
    const ssr = ctx.require("ssr");
    const ssrMedia = ctx.service("ssrMedia");
    ctx.onDispose(
      ssr.addNavItem(
        (site) => {
          const s = site as unknown as ThemeSiteViewModel;
          return { label: s.t("nav.moments"), path: "/moments" };
        },
        { order: 20 },
      ),
    );

    ctx.onDispose(
      ssr.addPage({
        id: "moments",
        match: (path) => (path === "/moments" ? {} : null),
        async load({ db, preloadedSite }) {
          const batch = await fetchMomentsPageFast(db as unknown as D1Database, {
            limit: 50,
            offset: 0,
            preloadedSite: preloadedSite as never,
            fetchVariants: ssrMedia
              ? async (client, urls) =>
                  (await ssrMedia.fetchVariants(client, urls)) as MediaVariantsLookup
              : undefined,
          });
          return {
            data: batch,
            site: batch.site as unknown as Record<string, unknown>,
          };
        },
        needsEnhancer(data, site) {
          const batch = data as Awaited<ReturnType<typeof fetchMomentsPageFast>>;
          const s = site as unknown as ThemeSiteViewModel;
          const { items } = batch.localizeMoments(s.locale);
          return items.some((m) => m.media.length > 0 || m.renderedHtml.includes("<img"));
        },
        render({ data, theme, site, render, slots }) {
          const t = theme as unknown as RinTheme;
          const s = site as unknown as ThemeSiteViewModel;
          const batch = data as Awaited<ReturnType<typeof fetchMomentsPageFast>>;
          const { items, total } = batch.localizeMoments(s.locale);
          const hasImages = items.some(
            (m) => m.media.length > 0 || m.renderedHtml.includes("<img"),
          );
          const pageNode = t.pages.Moments
            ? t.pages.Moments({
                model: { site: s, moments: items, total },
                slots: slots as never,
                render: render as never,
              })
            : (() => {
                const Layout = t.Layout;
                return (
                  <Layout
                    site={s}
                    render={render as never}
                    headerActions={slots.headerActions as never}
                    title={s.t("nav.moments")}
                  >
                    <Container>
                      <Column gap={4}>
                        <Text as="h1" size="xl" weight="bold">
                          {s.t("nav.moments")}
                        </Text>
                        {items.map((m) => (
                          <div key={m.id}>{raw(m.renderedHtml)}</div>
                        ))}
                        {hasImages ? (
                          <div hidden data-rin-prose-enhance="" data-has-images="" />
                        ) : null}
                      </Column>
                    </Container>
                  </Layout>
                );
              })();
          return pageNode;
        },
      }),
    );
  },
});

export default momentsSsrPlugin;
