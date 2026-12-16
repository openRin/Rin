/** @jsxImportSource @openrin/theme-sdk */
import type { CommentDTO, CommentStatus, EntryStatsDTO, TagDTO } from "@openrin/contracts/lite";
import { estimateHllCount } from "@openrin/core";
import {
  fetchFriendsPageFast,
  fetchMomentsPageFast,
  fetchPublishedEntriesBatchFast,
  PUBLIC_ENTRY_LISTED_SQL,
} from "@openrin/core/fast-reader";
import { defineSsrPlugin } from "@openrin/plugin-kernel/ssr";
import {
  Column,
  Container,
  RinEmptyState,
  type RinTheme,
  Row,
  raw,
  type SsrNode,
  Text,
  type ThemeSiteViewModel,
} from "@openrin/theme-sdk";
import type { RegisteredSsrPluginEntry } from "../lib/ssr-kernel.ts";
import { StaticComments } from "../ssr/components/StaticComments.tsx";
import { rendererJsxSsrPlugin } from "./renderer-jsx.tsx";

export const BUILTIN_SSR_PLUGINS: readonly RegisteredSsrPluginEntry[] = [
  rendererJsxSsrPlugin,
  {
    id: "tags",
    defaultEnabled: true,
    load: () =>
      defineSsrPlugin({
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
                const batch = await fetchPublishedEntriesBatchFast(db as unknown as D1Database, {
                  type: "post",
                  preloadedSite: preloadedSite as never,
                  contributors: [],
                });
                const tagsRes = await db
                  .prepare(
                    `SELECT tg.id, tg.slug, tg.name, COUNT(DISTINCT et.entry_id) AS count FROM tags tg INNER JOIN entry_tags et ON et.tag_id = tg.id INNER JOIN entries e ON e.id = et.entry_id WHERE e.type = 'post' AND ${PUBLIC_ENTRY_LISTED_SQL} GROUP BY tg.id, tg.slug, tg.name ORDER BY count DESC, tg.name ASC`,
                  )
                  .all<TagDTO>();
                return {
                  data: { batch, tags: tagsRes.results ?? [] },
                  site: batch.site as unknown as Record<string, unknown>,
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
                const tagRow = await db
                  .prepare(
                    `SELECT t.id, t.slug, t.name FROM tags t WHERE t.slug = ? AND EXISTS (SELECT 1 FROM entry_tags et INNER JOIN entries e ON e.id = et.entry_id WHERE et.tag_id = t.id AND e.type = 'post' AND ${PUBLIC_ENTRY_LISTED_SQL}) LIMIT 1`,
                  )
                  .bind(tagSlug)
                  .first<{ id: number; slug: string; name: string }>();
                if (!tagRow) return null;
                const entriesRes = await db
                  .prepare(`SELECT et.entry_id FROM entry_tags et WHERE et.tag_id = ?`)
                  .bind(tagRow.id)
                  .all<{ entry_id: number }>();
                const taggedIds = new Set((entriesRes.results ?? []).map((r) => r.entry_id));
                const batch = await fetchPublishedEntriesBatchFast(db as unknown as D1Database, {
                  type: "post",
                  preloadedSite: preloadedSite as never,
                  contributors: [],
                });
                return {
                  data: { batch, tagSlug, tagName: tagRow.name, taggedIds },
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
                  taggedIds: Set<number>;
                };
                const { items } = d.batch.mapEntries(s.locale, { limit: 500, offset: 0 });
                const entries = items.filter((e) => d.taggedIds.has(e.id));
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
      }),
  },
  {
    id: "comments",
    defaultEnabled: true,
    load: () =>
      defineSsrPlugin({
        id: "comments",
        inject: ["ssr"],
        apply(ctx) {
          const ssr = ctx.require("ssr");
          ctx.onDispose(
            ssr.extendPageBatch("entry", ({ db, params }) => {
              const subQuery = params.subQuery as string | undefined;
              const bindArgs = params.bindArgs as unknown[] | undefined;
              if (!subQuery || !bindArgs) return null;
              return {
                statements: [
                  db
                    .prepare(
                      `SELECT c.id, c.entry_id, c.parent_id, c.guest_name, c.guest_website, c.user_id, c.content, c.status, c.created_at, u.display_name AS user_display_name, u.avatar_url AS user_avatar FROM comments c LEFT JOIN users u ON c.user_id = u.id WHERE c.entry_id = ${subQuery} AND c.status = 'approved' ORDER BY c.created_at ASC, c.id ASC`,
                    )
                    .bind(...bindArgs),
                ],
                parse(results, state) {
                  const rows = (results[0]?.results ?? []) as Array<{
                    id: number;
                    entry_id: number;
                    parent_id: number | null;
                    guest_name: string;
                    guest_website: string;
                    user_id: number | null;
                    content: string;
                    status: string;
                    created_at: string;
                    user_display_name: string | null;
                    user_avatar: string | null;
                  }>;
                  state.comments = rows.map(
                    (r): CommentDTO => ({
                      id: r.id,
                      entryId: r.entry_id,
                      parentId: r.parent_id ?? null,
                      authorName: r.user_display_name ?? (r.guest_name || "Guest"),
                      authorAvatar: r.user_avatar ?? null,
                      authorWebsite: r.guest_website || null,
                      isRegisteredUser: Boolean(r.user_id),
                      content: r.content,
                      status: r.status as CommentStatus,
                      createdAt: r.created_at,
                    }),
                  );
                },
              };
            }),
          );

          ctx.onDispose(
            ssr.addSlot("entry:after-content", ({ mode, site, model, renderIsland }) => {
              if (mode !== "entry") return null;
              const s = site as unknown as ThemeSiteViewModel & { turnstileSiteKey?: string };
              const m = model as { entry: { id: number }; comments: CommentDTO[] };
              return StaticComments({
                entryId: m.entry.id,
                comments: m.comments ?? [],
                locale: s.locale,
                turnstileSiteKey: s.turnstileSiteKey,
                t: s.t,
                renderIsland: renderIsland as never,
              });
            }),
          );
        },
      }),
  },
  {
    id: "analytics",
    defaultEnabled: true,
    load: () =>
      defineSsrPlugin({
        id: "analytics",
        inject: ["ssr"],
        apply(ctx) {
          const ssr = ctx.require("ssr");
          ctx.onDispose(
            ssr.extendPageBatch("entry", ({ db, params }) => {
              const subQuery = params.subQuery as string | undefined;
              const bindArgs = params.bindArgs as unknown[] | undefined;
              if (!subQuery || !bindArgs) return null;
              return {
                statements: [
                  db
                    .prepare(
                      `SELECT entry_id, pv, hll_data FROM entry_stats WHERE entry_id = ${subQuery} LIMIT 1`,
                    )
                    .bind(...bindArgs),
                ],
                parse(results, state) {
                  const row = results[0]?.results?.[0] as
                    | { entry_id: number; pv: number; hll_data: string }
                    | undefined;
                  if (row) {
                    const stats: EntryStatsDTO = {
                      entryId: row.entry_id,
                      pv: Number(row.pv ?? 0),
                      uv: estimateHllCount(row.hll_data ?? ""),
                    };
                    state.stats = stats;
                  }
                },
              };
            }),
          );

          ctx.onDispose(
            ssr.addSlot("entry:meta", ({ mode, site, model }) => {
              if (mode !== "entry") return null;
              const s = site as unknown as ThemeSiteViewModel;
              const m = model as { entry: { id: number }; stats: EntryStatsDTO };
              const template = s.t("entry.viewsLabel", { pv: "__PV__", uv: "__UV__" });
              return {
                needsEnhancer: true,
                node: (
                  <span data-rin-visit-entry={m.entry.id} data-views-template={`· ${template}`}>
                    · {s.t("entry.viewsLabel", { pv: m.stats.pv, uv: m.stats.uv })}
                  </span>
                ),
              };
            }),
          );
        },
      }),
  },
  {
    id: "analytics-insights",
    defaultEnabled: true,
    load: () =>
      defineSsrPlugin({
        id: "analytics-insights",
        inject: ["ssr"],
        apply(ctx) {
          const ssr = ctx.require("ssr");
          ctx.onDispose(
            ssr.addSlot("head:extra", ({ mode, url, site }) => {
              const s = site as unknown as ThemeSiteViewModel;
              if (mode === "not_found" || (mode === "entry" && s.modules.analytics)) {
                return null;
              }
              const safePath = url.pathname.replace(/["&<>]/g, "");
              return {
                needsEnhancer: true,
                node: raw(`<meta name="rin-visit-path" content="${safePath}" />`),
              };
            }),
          );
        },
      }),
  },
  {
    id: "moments",
    defaultEnabled: true,
    load: () =>
      defineSsrPlugin({
        id: "moments",
        inject: ["ssr"],
        apply(ctx) {
          const ssr = ctx.require("ssr");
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
                            </Column>
                          </Container>
                        </Layout>
                      );
                    })();
                return hasImages ? (
                  <>
                    {pageNode}
                    <div hidden data-rin-prose-enhance="" data-has-images="" />
                  </>
                ) : (
                  pageNode
                );
              },
            }),
          );
        },
      }),
  },
  {
    id: "friends",
    defaultEnabled: true,
    load: () =>
      defineSsrPlugin({
        id: "friends",
        inject: ["ssr"],
        apply(ctx) {
          const ssr = ctx.require("ssr");
          ctx.onDispose(
            ssr.addNavItem(
              (site) => {
                const s = site as unknown as ThemeSiteViewModel;
                return { label: s.t("nav.friends"), path: "/friends" };
              },
              { order: 30 },
            ),
          );

          ctx.onDispose(
            ssr.addPage({
              id: "friends",
              match: (path) => (path === "/friends" ? {} : null),
              async load({ db, preloadedSite }) {
                const batch = await fetchFriendsPageFast(
                  db as unknown as D1Database,
                  preloadedSite as never,
                );
                return {
                  data: batch,
                  site: batch.site as unknown as Record<string, unknown>,
                };
              },
              render({ data, theme, site, render, slots, renderIsland }) {
                const t = theme as unknown as RinTheme;
                const s = site as unknown as ThemeSiteViewModel & { turnstileSiteKey?: string };
                const batch = data as Awaited<ReturnType<typeof fetchFriendsPageFast>>;
                const friendApply = renderIsland({
                  name: "FriendApply",
                  hydrate: "idle",
                  props: {
                    locale: s.locale,
                    turnstileSiteKey: s.turnstileSiteKey ?? "",
                  },
                });
                if (t.pages.Friends) {
                  return t.pages.Friends({
                    model: {
                      site: s,
                      friends: batch.friends,
                      noticeHtml: batch.site.friendsNoticeHtml || "",
                    },
                    slots: { ...slots, friendApply } as never,
                    render: render as never,
                  });
                }
                const Layout = t.Layout;
                return (
                  <Layout
                    site={s}
                    render={render as never}
                    headerActions={slots.headerActions as never}
                    title={s.t("nav.friends")}
                  >
                    <Container>
                      <Column gap={4}>
                        <Text as="h1" size="xl" weight="bold">
                          {s.t("nav.friends")}
                        </Text>
                        {batch.friends.map((f) => (
                          <a key={f.id} href={f.siteUrl}>
                            {f.name}
                          </a>
                        ))}
                        {friendApply as SsrNode}
                      </Column>
                    </Container>
                  </Layout>
                );
              },
            }),
          );
        },
      }),
  },
  {
    id: "search",
    defaultEnabled: true,
    load: () =>
      defineSsrPlugin({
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
      }),
  },
  {
    id: "ai-summary",
    defaultEnabled: false,
    load: () =>
      defineSsrPlugin({
        id: "ai-summary",
        inject: ["ssr"],
        apply(ctx) {
          const ssr = ctx.require("ssr");
          ctx.onDispose(
            ssr.addSlot(
              "entry:after-content",
              ({ mode, model }) => {
                if (mode !== "entry") return null;
                const m = model as { entry?: { aiSummary?: string | null } };
                if (!m.entry?.aiSummary) return null;
                return (
                  <aside class="rin-ai-summary-box" data-rin-ai-summary="">
                    <Text as="p" size="sm">
                      {m.entry.aiSummary}
                    </Text>
                  </aside>
                );
              },
              { order: -10 },
            ),
          );
        },
      }),
  },
];
