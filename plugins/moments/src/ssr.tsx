/** @jsxImportSource @openrin/jsx */
import type { MediaVariantsLookup } from "@openrin/contracts/lite";
import { defineSsrPlugin } from "@openrin/plugin-kernel/ssr";
import { type RinTheme, raw, type ThemeSiteViewModel } from "@openrin/theme-sdk";
import { Column, Container, Text } from "@openrin/ui/ssr";
import { registerMomentsPublicI18n } from "./i18n/public.ts";
import { fetchMomentsPageFast } from "./server/fast-reader.ts";

registerMomentsPublicI18n();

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
          return items.some(
            (m) =>
              m.media.length > 0 ||
              m.renderedHtml.includes("<img") ||
              m.renderedHtml.includes("<pre") ||
              m.renderedHtml.includes("data-rin-math=") ||
              m.renderedHtml.includes('class="katex') ||
              m.renderedHtml.includes('data-language="mermaid"'),
          );
        },
        render({ data, theme, site, render, slots }) {
          const t = theme as unknown as RinTheme;
          const s = site as unknown as ThemeSiteViewModel;
          const batch = data as Awaited<ReturnType<typeof fetchMomentsPageFast>>;
          const { items, total } = batch.localizeMoments(s.locale);
          const hasCode = items.some((m) => m.renderedHtml.includes("<pre"));
          const hasMath = items.some(
            (m) =>
              m.renderedHtml.includes("data-rin-math=") || m.renderedHtml.includes('class="katex'),
          );
          const hasMermaid = items.some((m) => m.renderedHtml.includes('data-language="mermaid"'));
          const hasImages = items.some(
            (m) => m.media.length > 0 || m.renderedHtml.includes("<img"),
          );
          const needsProseEnhance = hasCode || hasMath || hasMermaid || hasImages;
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
                        {needsProseEnhance ? (
                          <div
                            hidden
                            data-rin-prose-enhance=""
                            data-copy-label={s.t("entry.copyCode")}
                            data-copied-label={s.t("entry.copiedCode")}
                            data-has-code={hasCode}
                            data-has-math={hasMath}
                            data-has-mermaid={hasMermaid}
                            data-has-images={hasImages}
                          />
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
