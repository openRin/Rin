/** @jsxImportSource @openrin/theme-sdk */
import { fetchFriendsPageFast } from "@openrin/core/fast-reader";
import { defineSsrPlugin } from "@openrin/plugin-kernel/ssr";
import {
  Column,
  Container,
  type RinTheme,
  type SsrNode,
  Text,
  type ThemeSiteViewModel,
} from "@openrin/theme-sdk";

export const friendsSsrPlugin = defineSsrPlugin({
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
});

export default friendsSsrPlugin;
