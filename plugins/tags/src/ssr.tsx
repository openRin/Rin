/** @jsxImportSource @openrin/theme-sdk */
import type { TagDTO } from "@openrin/contracts/lite";
import {
  type FastBatchContributor,
  fetchPublishedEntriesBatchFast,
  NAV_PAGES_SQL,
  PUBLIC_ENTRY_LISTED_SQL,
  parseSiteBatch,
  SITE_SQL,
} from "@openrin/core/fast-reader";
import { defineSsrPlugin } from "@openrin/plugin-kernel/ssr";
import {
  Column,
  Container,
  RinEmptyState,
  type RinTheme,
  Row,
  Text,
  type ThemeSiteViewModel,
} from "@openrin/theme-sdk";

export default defineSsrPlugin({
  id: "tags",
  inject: ["ssr"],
  apply(ctx) {
    const ssr = ctx.require("ssr");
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
        const type = String(params.type ?? "post");
        const tagSlug = typeof params.tagSlug === "string" ? params.tagSlug : undefined;
        const stmts = [
          db
            .prepare(
              `SELECT et.entry_id, tg.id AS tag_id, tg.slug, tg.name FROM entry_tags et INNER JOIN tags tg ON et.tag_id = tg.id INNER JOIN entries e ON et.entry_id = e.id WHERE e.type = ? AND ${PUBLIC_ENTRY_LISTED_SQL}`,
            )
            .bind(type),
        ];
        if (tagSlug) {
          stmts.push(
            db
              .prepare(
                `SELECT t.id, t.slug, t.name FROM tags t WHERE t.slug = ? AND EXISTS (SELECT 1 FROM entry_tags et INNER JOIN entries e ON e.id = et.entry_id WHERE et.tag_id = t.id AND e.type = ? AND ${PUBLIC_ENTRY_LISTED_SQL}) LIMIT 1`,
              )
              .bind(tagSlug, type),
          );
        }
        return {
          statements: stmts,
          parse(results, state) {
            const rows = (results[0]?.results ?? []) as Array<{
              entry_id: number;
              tag_id: number;
              slug: string;
              name: string;
            }>;
            const map = new Map<number, TagDTO[]>();
            for (const row of rows) {
              const list = map.get(row.entry_id) ?? [];
              list.push({ id: row.tag_id, slug: row.slug, name: row.name });
              map.set(row.entry_id, list);
            }
            state.tagsByEntry = map;
            if (tagSlug && results[1]) {
              state.matchedTag = (results[1]?.results?.[0] ?? null) as TagDTO | null;
            }
          },
        };
      }),
    );

    ctx.onDispose(
      ssr.extendPageBatch("entry", ({ db, params }) => {
        const subQuery = params.subQuery as string | undefined;
        const bindArgs = params.bindArgs as unknown[] | undefined;
        if (!subQuery || !bindArgs) return null;
        return {
          statements: [
            db
              .prepare(
                `SELECT tg.id AS tag_id, tg.slug, tg.name FROM entry_tags et INNER JOIN tags tg ON et.tag_id = tg.id WHERE et.entry_id = ${subQuery}`,
              )
              .bind(...bindArgs),
          ],
          parse(results, state) {
            const rows = (results[0]?.results ?? []) as Array<{
              tag_id: number;
              slug: string;
              name: string;
            }>;
            state.entryTags = rows.map((tg) => ({
              id: tg.tag_id,
              slug: tg.slug,
              name: tg.name,
            }));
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
          const tagsDetailContributor: FastBatchContributor = {
            buildStatements(session, ctx) {
              return [
                session
                  .prepare(
                    `SELECT et.entry_id, tg.id AS tag_id, tg.slug, tg.name FROM entry_tags et INNER JOIN tags tg ON et.tag_id = tg.id INNER JOIN entries e ON et.entry_id = e.id WHERE e.type = ? AND ${PUBLIC_ENTRY_LISTED_SQL}`,
                  )
                  .bind(ctx.type),
                session
                  .prepare(
                    `SELECT t.id, t.slug, t.name FROM tags t WHERE t.slug = ? AND EXISTS (SELECT 1 FROM entry_tags et INNER JOIN entries e ON e.id = et.entry_id WHERE et.tag_id = t.id AND e.type = ? AND ${PUBLIC_ENTRY_LISTED_SQL}) LIMIT 1`,
                  )
                  .bind(tagSlug, ctx.type),
              ];
            },
            parseResults(results, offset, state) {
              const rows = (results[offset]?.results ?? []) as Array<{
                entry_id: number;
                tag_id: number;
                slug: string;
                name: string;
              }>;
              const map = new Map<number, TagDTO[]>();
              for (const row of rows) {
                const list = map.get(row.entry_id) ?? [];
                list.push({ id: row.tag_id, slug: row.slug, name: row.name });
                map.set(row.entry_id, list);
              }
              state.tagsByEntry = map;
              state.matchedTag = (results[offset + 1]?.results?.[0] ?? null) as TagDTO | null;
              return 2;
            },
          };

          const batch = await fetchPublishedEntriesBatchFast(db as unknown as D1Database, {
            type: "post",
            tagSlug,
            preloadedSite: preloadedSite as never,
            contributors: [tagsDetailContributor],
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
