/** @jsxImportSource @openrin/jsx */
import { sanitizeHttpUrl } from "@openrin/blog-core";
import type { MediaVariantsLookup } from "@openrin/contracts/lite";
import type { SsrNode } from "@openrin/jsx";
import {
  defineSsrPlugin,
  type SsrMediaService,
  type SsrRegistryService,
} from "@openrin/plugin-kernel/ssr";
import {
  registerSettingProvenance,
  registerTableProvenance,
} from "@openrin/server/input-provenance";
import type { RinTheme, ThemeSiteViewModel } from "@openrin/theme-sdk";
import { Column, Container, Text } from "@openrin/ui/ssr";
import { registerFriendsPublicI18n } from "./i18n/public.ts";
import { FRIENDS_SETTING_PROVENANCE_RULES, FRIENDS_TABLE_PROVENANCE } from "./provenance.ts";
import { fetchFriendsPageFast } from "./server/fast-reader.ts";

registerFriendsPublicI18n();

export const friendsSsrPlugin = defineSsrPlugin({
  id: "friends",
  inject: { required: ["ssr"], optional: ["ssrMedia"] },
  apply(ctx) {
    const ssr = ctx.require("ssr") as SsrRegistryService;
    const ssrMedia = ctx.service("ssrMedia") as SsrMediaService | undefined;
    ctx.onDispose(registerTableProvenance(FRIENDS_TABLE_PROVENANCE));
    for (const rule of FRIENDS_SETTING_PROVENANCE_RULES) {
      ctx.onDispose(registerSettingProvenance(rule));
    }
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
            ssrMedia
              ? async (client, urls) =>
                  (await ssrMedia.fetchVariants(client, urls)) as MediaVariantsLookup
              : undefined,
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
                noticeHtml: batch.noticeHtml || "",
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
                  {batch.friends.map((f) => {
                    const safeHref = sanitizeHttpUrl(f.siteUrl);
                    return safeHref ? (
                      <a key={f.id} href={safeHref} target="_blank" rel="noopener noreferrer">
                        {f.name}
                      </a>
                    ) : (
                      <span key={f.id}>{f.name}</span>
                    );
                  })}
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
