/** @jsxImportSource @openrin/jsx */

import type { MediaBlurHashLookup, MediaVariantsLookup } from "@openrin/contracts/lite";
import { defineSsrPlugin } from "@openrin/plugin-kernel/ssr";
import { getActiveReadTraceDeps, registerTableProvenance } from "@openrin/server/input-provenance";
import {
  buildPaginationHref,
  type RinTheme,
  raw,
  type ThemeSiteViewModel,
} from "@openrin/theme-sdk";
import { Column, Container, Row, Text } from "@openrin/ui/ssr";
import { registerMomentsPublicI18n } from "./i18n/public.ts";
import { scopeMomentStyleBlocks } from "./lib/scope-styles.ts";
import { MOMENT_RULE } from "./provenance.ts";
import { fetchMomentsPageFast } from "./server/fast-reader.ts";

registerMomentsPublicI18n();

export const MOMENTS_PAGE_SIZE = 20;
export const MOMENTS_PAGE_RE = /^\/moments\/page\/(\d+)$/;

type MomentsPageData = Awaited<ReturnType<typeof fetchMomentsPageFast>> & {
  page?: number;
  pageSize?: number;
};

export const momentsSsrPlugin = defineSsrPlugin({
  id: "moments",
  inject: { required: ["ssr"], optional: ["ssrMedia"] },
  apply(ctx) {
    const ssr = ctx.require("ssr");
    const ssrMedia = ctx.service("ssrMedia");
    ctx.onDispose(registerTableProvenance(MOMENT_RULE));
    ctx.onDispose(
      ssr.addNavItem(
        (site) => {
          const s = site as unknown as ThemeSiteViewModel;
          return {
            label: s.t("nav.moments"),
            path: "/moments",
            activePatterns: [/^\/moments(?:\/page\/\d+)?$/],
          };
        },
        { order: 20 },
      ),
    );

    ctx.onDispose(
      ssr.addPage<MomentsPageData>({
        id: "moments",
        match: (path): Record<string, string> | null => {
          if (path === "/moments") return {};
          const m = path.match(MOMENTS_PAGE_RE);
          if (!m) return null;
          const n = Number(m[1]);
          return Number.isSafeInteger(n) && n >= 1 ? { page: m[1]! } : null;
        },
        async load({ db, preloadedSite, url }, params) {
          const rawPage = params.page ? Number(params.page) : Number(url.searchParams.get("page"));
          const page = Number.isSafeInteger(rawPage) && rawPage > 0 ? rawPage : 1;
          const offset = (page - 1) * MOMENTS_PAGE_SIZE;
          const mediaSvc = ssrMedia as unknown as
            | {
                fetchVariants: (
                  db: unknown,
                  urls: Iterable<string | null | undefined>,
                ) => Promise<MediaVariantsLookup>;
                fetchMediaMetadata?: (
                  db: unknown,
                  urls: Iterable<string | null | undefined>,
                ) => Promise<{
                  variantsByUrl: MediaVariantsLookup;
                  blurhashByUrl: MediaBlurHashLookup;
                }>;
              }
            | undefined;
          const batch = await fetchMomentsPageFast(db as unknown as D1Database, {
            limit: MOMENTS_PAGE_SIZE,
            offset,
            preloadedSite: preloadedSite as never,
            fetchMediaMetadata: mediaSvc?.fetchMediaMetadata
              ? (client, urls) => mediaSvc.fetchMediaMetadata!(client, urls)
              : undefined,
            fetchVariants: mediaSvc
              ? (client, urls) => mediaSvc.fetchVariants(client, urls)
              : undefined,
          });
          const deps = getActiveReadTraceDeps(db);
          if (deps) {
            for (const item of batch.localizeMoments().items) deps.add(`moment:${item.id}`);
          }
          return {
            data: { ...batch, page, pageSize: MOMENTS_PAGE_SIZE },
            site: batch.site as unknown as Record<string, unknown>,
          };
        },
        needsEnhancer(data, site) {
          const d = data as MomentsPageData;
          const s = site as unknown as ThemeSiteViewModel;
          const { items } = d.localizeMoments(s.locale);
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
          const d = data as MomentsPageData;
          const page = Math.max(1, d.page ?? 1);
          const pageSize = Math.max(1, d.pageSize ?? MOMENTS_PAGE_SIZE);
          const { items: rawItems, total } = d.localizeMoments(s.locale);
          const items = rawItems.map((m) =>
            m.renderedHtml.includes("<style") || m.renderedHtml.includes("<STYLE")
              ? { ...m, renderedHtml: scopeMomentStyleBlocks(m.renderedHtml, m.id) }
              : m,
          );
          const hasCode = items.some((m) => m.renderedHtml.includes("<pre"));
          const hasMath = items.some(
            (m) =>
              m.renderedHtml.includes("data-rin-math=") || m.renderedHtml.includes('class="katex'),
          );
          const hasMermaid = items.some((m) => m.renderedHtml.includes('data-language="mermaid"'));
          const hasImages = items.some(
            (m) => m.media.length > 0 || m.renderedHtml.includes("<img"),
          );
          const hasLive = items.some((m) => m.renderedHtml.includes('data-rin-live="1"'));
          const needsProseEnhance = hasCode || hasMath || hasMermaid || hasImages || hasLive;
          if (t.pages.Moments) {
            return t.pages.Moments({
              model: { site: s, moments: items, total, page, pageSize } as never,
              slots: slots as never,
              render: render as never,
            });
          }

          const totalPages = Math.max(1, Math.ceil(total / Math.max(1, pageSize)));
          const paginationOpts = {
            basePath: "/moments",
            locale: s.locale,
            defaultLocale: s.defaultLocale,
          };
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
                    <div key={m.id} data-rin-moment-scope={`m-${m.id}`}>
                      {raw(m.renderedHtml)}
                    </div>
                  ))}
                  {totalPages > 1 ? (
                    <nav aria-label="Pagination">
                      <Row gap={3} align="center" justify="center">
                        {page > 1 ? (
                          <a href={buildPaginationHref(page - 1, paginationOpts)} rel="prev">
                            {s.t("entry.prevPage")}
                          </a>
                        ) : null}
                        <Text size="xs" tone="muted">
                          {s.t("entry.pageInfo", { page, totalPages })}
                        </Text>
                        {page < totalPages ? (
                          <a href={buildPaginationHref(page + 1, paginationOpts)} rel="next">
                            {s.t("entry.nextPage")}
                          </a>
                        ) : null}
                      </Row>
                    </nav>
                  ) : null}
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
                      data-has-live={hasLive}
                    />
                  ) : null}
                </Column>
              </Container>
            </Layout>
          );
        },
      }),
    );
  },
});

export default momentsSsrPlugin;
