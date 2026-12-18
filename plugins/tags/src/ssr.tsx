/** @jsxImportSource @openrin/jsx */

import type { EntryType, TagDTO } from "@openrin/blog-core/contracts";
import {
  type FastD1Client,
  fetchPublishedEntriesBatchFast,
  NAV_PAGES_SQL,
  PUBLIC_ENTRY_LISTED_SQL,
  parseSiteBatch,
  SITE_SQL,
} from "@openrin/blog-core/fast-reader";
import { defineSsrPlugin } from "@openrin/plugin-kernel/ssr";
import type { RinTheme, ThemeSiteViewModel } from "@openrin/theme-sdk";
import { Column, Container, RinEmptyState, Row, Text } from "@openrin/ui/ssr";
import { tagsEntriesContributor, tagsEntryContributor } from "./server/contributors.ts";

export default defineSsrPlugin({
  id: "tags",
  inject: { required: ["ssr"], optional: ["ssrMedia"] },
  apply(ctx) {
    const ssr = ctx.require("ssr");
    const ssrMedia = ctx.service("ssrMedia");
    ctx.onDispose(
      ssr.addNavItem(
        (site) => {
          const s = site as unknown as ThemeSiteViewModel;
          return { label: s.t("nav.tags"), path: "/tags" };
        },
        { order: 10 },
      ),
    );

    ctx.onDispose(
      ssr.extendPageBatch("entries", ({ db, params }) => {
        const session = db as unknown as FastD1Client;
        const type = (params.type ?? "post") as EntryType;
        const tagSlug = typeof params.tagSlug === "string" ? params.tagSlug : undefined;
        const entryIds = Array.isArray(params.entryIds) ? (params.entryIds as number[]) : undefined;
        const filterPlan = tagsEntriesContributor.buildFilter?.(session, { type, tagSlug });
        const stmts =
          tagsEntriesContributor.buildStatements?.(session, {
            type,
            tagSlug,
            entryIds,
          }) ?? [];
        return {
          filter: filterPlan
            ? {
                whereSql: filterPlan.whereSql,
                whereArgs: filterPlan.whereArgs,
                rtt1Statements: filterPlan.rtt1Statements as never[],
                parseRtt1: filterPlan.parseRtt1
                  ? (results, state) => {
                      filterPlan.parseRtt1!(results as never[], 0, state as never);
                    }
                  : undefined,
              }
            : null,
          statements: stmts as never[],
          parse(results, state) {
            tagsEntriesContributor.parseResults?.(
              results as never[],
              0,
              state as never,
              undefined,
              stmts.length,
            );
          },
        };
      }),
    );

    ctx.onDispose(
      ssr.extendPageBatch("entry", ({ db, params }) => {
        const subQuery = params.subQuery as string | undefined;
        const bindArgs = params.bindArgs as (string | number)[] | undefined;
        if (!subQuery || !bindArgs) return null;
        const stmts =
          tagsEntryContributor.buildStatements?.(db as unknown as FastD1Client, {
            type: "post",
            subQuery,
            bindArgs,
          }) ?? [];
        return {
          statements: stmts as never[],
          parse(results, state) {
            tagsEntryContributor.parseResults?.(results as never[], 0, state as never);
          },
        };
      }),
    );

    ctx.onDispose(
      ssr.addPage({
        id: "tags-index",
        match: (path) => (path === "/tags" ? {} : null),
        async load({ db, preloadedSite }) {
          const tagsSql = `SELECT tg.id, tg.slug, tg.name, COUNT(DISTINCT et.entry_id) AS count FROM tags tg INNER JOIN entry_tags et ON et.tag_id = tg.id INNER JOIN entries e ON e.id = et.entry_id WHERE e.type = 'post' AND ${PUBLIC_ENTRY_LISTED_SQL} GROUP BY tg.id, tg.slug, tg.name ORDER BY count DESC, tg.name ASC`;
          if (preloadedSite) {
            const tagsRes = await db.prepare(tagsSql).all<TagDTO>();
            return {
              data: { tags: tagsRes.results ?? [] },
              site: preloadedSite,
            };
          }
          const [siteRes, navRes, tagsRes] = await db.batch([
            db.prepare(SITE_SQL),
            db.prepare(NAV_PAGES_SQL),
            db.prepare(tagsSql),
          ]);
          const site = parseSiteBatch([siteRes, navRes] as unknown as D1Result<unknown>[]);
          return {
            data: { tags: (tagsRes?.results ?? []) as unknown as TagDTO[] },
            site: site as unknown as Record<string, unknown>,
          };
        },
        render({ data, theme, site, render, slots }) {
          const t = theme as unknown as RinTheme;
          const s = site as unknown as ThemeSiteViewModel;
          const d = data as { tags: TagDTO[] };
          if (t.pages.Tags) {
            return t.pages.Tags({
              model: { site: s, tags: d.tags },
              slots: slots as never,
              render: render as never,
            });
          }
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
                  {d.tags.length === 0 ? (
                    <RinEmptyState title={s.t("tags.empty")} />
                  ) : (
                    <Row gap={2} wrap>
                      {d.tags.map((tag) => (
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
        },
      }),
    );

    ctx.onDispose(
      ssr.addPage({
        id: "tag-detail",
        match: (path) => {
          const m = path.match(/^\/tags\/([^/]+)$/);
          if (!m?.[1]) return null;
          try {
            return { slug: decodeURIComponent(m[1]) };
          } catch {
            return null;
          }
        },
        async load({ db, preloadedSite }, params) {
          const tagSlug = params.slug!;
          const contributors = [
            tagsEntriesContributor,
            ...(ssrMedia
              ? [
                  {
                    async afterBatch(
                      session: unknown,
                      batchCtx: { mediaUrls: readonly string[] },
                      state: Record<string, unknown>,
                    ) {
                      state.variantsByUrl = await ssrMedia.fetchVariants(
                        session,
                        batchCtx.mediaUrls,
                      );
                    },
                  },
                ]
              : []),
          ];
          const batch = await fetchPublishedEntriesBatchFast(db as unknown as D1Database, {
            type: "post",
            tagSlug,
            preloadedSite: preloadedSite as never,
            pagination: { limit: 100, offset: 0 },
            contributors: contributors as never,
          });
          if (!batch.tag) return null;
          return {
            data: { batch, tagSlug, tagName: batch.tag.name },
            site: batch.site as unknown as Record<string, unknown>,
          };
        },
        render({ data, theme, site, render, slots }) {
          const t = theme as unknown as RinTheme;
          const s = site as unknown as ThemeSiteViewModel;
          const d = data as {
            batch: Awaited<ReturnType<typeof fetchPublishedEntriesBatchFast>>;
            tagSlug: string;
            tagName: string;
          };
          const { items: entries } = d.batch.mapEntries(s.locale, { limit: 500, offset: 0 });
          if (t.pages.TagDetail) {
            return t.pages.TagDetail({
              model: { site: s, tagSlug: d.tagSlug, tagName: d.tagName, entries },
              slots: slots as never,
              render: render as never,
            });
          }
          const Layout = t.Layout;
          return (
            <Layout
              site={s}
              render={render as never}
              headerActions={slots.headerActions as never}
              title={`#${d.tagName}`}
            >
              <Container>
                <Column gap={4}>
                  <Text as="h1" size="xl" weight="bold">
                    #{d.tagName}
                  </Text>
                  {entries.map((entry) => (
                    <a key={entry.id} href={`/post/${entry.slug}`}>
                      {entry.title}
                    </a>
                  ))}
                </Column>
              </Container>
            </Layout>
          );
        },
      }),
    );
  },
});
