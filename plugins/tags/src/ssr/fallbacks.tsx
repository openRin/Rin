/** @jsxImportSource @openrin/jsx */

import type { EntrySummaryDTO, TagDTO } from "@openrin/blog-core/contracts";
import { buildPaginationHref, type RinTheme, type ThemeSiteViewModel } from "@openrin/theme-sdk";
import { Column, Container, RinEmptyState, Row, Text } from "@openrin/ui/ssr";

export function renderTagsIndexFallback(params: {
  tags: TagDTO[];
  theme: RinTheme;
  site: ThemeSiteViewModel;
  slots: { headerActions?: unknown };
  render: unknown;
}) {
  const { tags, theme: t, site: s, slots, render } = params;
  const Layout = t.Layout;
  return (
    <Layout
      site={s}
      render={render as never}
      headerActions={slots.headerActions as never}
      title={s.t("nav.tags")}
    >
      <Container>
        <Column gap={4}>
          <Text as="h1" size="xl" weight="bold">
            {s.t("nav.tags")}
          </Text>
          {tags.length === 0 ? (
            <RinEmptyState title={s.t("tags.empty")} />
          ) : (
            <Row gap={2} wrap>
              {tags.map((tag) => (
                <a key={tag.slug} href={`/tags/${tag.slug}`}>
                  #{tag.name} ({tag.count ?? 0})
                </a>
              ))}
            </Row>
          )}
        </Column>
      </Container>
    </Layout>
  );
}

export function renderTagDetailFallback(params: {
  tagSlug: string;
  tagName: string;
  entries: EntrySummaryDTO[];
  page: number;
  totalPages: number;
  theme: RinTheme;
  site: ThemeSiteViewModel;
  slots: { headerActions?: unknown };
  render: unknown;
}) {
  const { tagSlug, tagName, entries, page, totalPages, theme: t, site: s, slots, render } = params;
  const paginationOpts = {
    basePath: `/tags/${encodeURIComponent(tagSlug)}`,
    locale: s.locale,
    defaultLocale: s.defaultLocale,
  };
  const prevHref = page > 1 ? buildPaginationHref(page - 1, paginationOpts) : null;
  const nextHref = page < totalPages ? buildPaginationHref(page + 1, paginationOpts) : null;
  const Layout = t.Layout;
  return (
    <Layout
      site={s}
      render={render as never}
      headerActions={slots.headerActions as never}
      title={`#${tagName}`}
    >
      <Container>
        <Column gap={4}>
          <Text as="h1" size="xl" weight="bold">
            #{tagName}
          </Text>
          {entries.map((entry) => (
            <a key={entry.id} href={entry.path ?? `/post/${entry.slug}`}>
              {entry.title}
            </a>
          ))}
          {totalPages > 1 ? (
            <nav aria-label="Pagination">
              <Row gap={3} align="center">
                {prevHref ? (
                  <a href={prevHref} rel="prev">
                    {s.t("entry.prevPage")}
                  </a>
                ) : null}
                <Text size="xs" tone="muted">
                  {s.t("entry.pageInfo", { page, totalPages })}
                </Text>
                {nextHref ? (
                  <a href={nextHref} rel="next">
                    {s.t("entry.nextPage")}
                  </a>
                ) : null}
              </Row>
            </nav>
          ) : null}
        </Column>
      </Container>
    </Layout>
  );
}
