/** @jsxImportSource @openrin/jsx */
import { describe, expect, test } from "bun:test";
import { loadTranslator } from "@openrin/i18n/async";
import { renderHtmlDocument, type SsrNode } from "@openrin/jsx";
import { defineSsrPlugin } from "@openrin/plugin-kernel/ssr";
import { themeClassic } from "@openrin/theme-classic";
import { themeClassicMeta } from "@openrin/theme-classic/meta";
import type { RinTheme, ThemeSiteViewModel } from "@openrin/theme-sdk";
import { Container, Text } from "@openrin/ui/ssr";
import {
  BUNDLED_FEATURE_MANIFESTS,
  BUNDLED_SERVER_PLUGINS,
  FORCED_MODULE_IDS,
} from "../../.rin/generated/server-plugins.ts";
import {
  BUNDLED_SSR_PLUGINS,
  BUNDLED_THEME_METADATA_LIST,
  BUNDLED_THEMES,
} from "../../.rin/generated/ssr-plugins.ts";
import { createTestSsrHost } from "../../node_modules/@openrin/web-host/lib/ssr-kernel.js";
import { setWorkerAppConfig } from "../../node_modules/@openrin/web-host/runtime-config.js";
import { renderThemeRoute } from "../../node_modules/@openrin/web-host/ssr/page-registry.js";

setWorkerAppConfig({
  themes: BUNDLED_THEMES,
  themeMetadata: BUNDLED_THEME_METADATA_LIST,
  serverPlugins: BUNDLED_SERVER_PLUGINS,
  ssrPlugins: BUNDLED_SSR_PLUGINS,
  featureManifests: BUNDLED_FEATURE_MANIFESTS,
  forcedModuleIds: FORCED_MODULE_IDS,
  aotDispatch: { routes: [], prefixRoutes: [] },
});

describe("SSR Plugin System v2", () => {
  test("custom community plugin renders inside themeClassic.Layout, emits custom island, and disposes cleanly", async () => {
    const t = await loadTranslator("en");
    const host = createTestSsrHost([
      {
        id: "guestbook",
        defaultEnabled: true,
        load: () =>
          defineSsrPlugin({
            id: "guestbook",
            inject: ["ssr"],
            apply(ctx) {
              const ssr = ctx.require("ssr");
              ctx.onDispose(ssr.addNavItem(() => ({ label: "Guestbook", path: "/guestbook" })));
              ctx.onDispose(
                ssr.addSlot("header:actions", () => <span data-plugin-header="guestbook">GB</span>),
              );
              ctx.onDispose(
                ssr.addPage({
                  id: "guestbook-page",
                  match: (path) => (path === "/guestbook" ? {} : null),
                  async load() {
                    return { data: { greeting: "Hello Community!" } };
                  },
                  render({ data, theme, site, render, slots, renderIsland }) {
                    const Layout = (theme as unknown as RinTheme).Layout;
                    const s = site as unknown as ThemeSiteViewModel;
                    const d = data as { greeting: string };
                    return (
                      <Layout
                        site={s}
                        render={render as never}
                        headerActions={slots.headerActions as never}
                        title="Guestbook"
                      >
                        <Container>
                          <Text as="h1" size="xl" weight="bold">
                            {d.greeting}
                          </Text>
                          {
                            renderIsland({
                              name: "guestbook:Form",
                              hydrate: "visible",
                              props: { maxLen: 200 },
                            }) as SsrNode
                          }
                        </Container>
                      </Layout>
                    );
                  },
                }),
              );
            },
          }),
      },
    ]);

    const modules = {
      tags: true,
      comments: false,
      search: false,
      moments: false,
      friends: false,
      analytics: false,
      "analytics-insights": false,
      "ai-summary": false,
      importer: false,
      notifications: true,
      mcp: false,
      guestbook: true,
    };
    await host.reconcile(modules, 1);

    const siteViewModel: ThemeSiteViewModel = {
      siteName: "Rin",
      siteDescription: "Blog",
      siteAvatar: "",
      siteFavicon: "",
      footerHtml: "",
      initialized: true,
      embeddedAdminEnabled: true,
      locale: "en",
      defaultLocale: "en",
      enabledLocales: ["en"],
      localeLinks: [],
      navItems: [],
      modules,
      themeSettings: {},
      t,
    };

    const matched = await host.matchAndLoadPage(
      "/guestbook",
      new URL("https://rin.example/guestbook"),
      {} as D1Database,
      siteViewModel as unknown as Record<string, unknown>,
    );
    expect(matched).not.toBeNull();

    const html = await renderHtmlDocument(
      renderThemeRoute(new URL("https://rin.example/guestbook"), {
        mode: "plugin",
        site: {
          initialized: true,
          siteName: "Rin",
          siteDescription: "Blog",
          siteAvatar: "",
          activeThemeId: "classic",
          themeSettings: {},
          i18n: { defaultLocale: "en", enabledLocales: ["en"], showUntranslatedInList: true },
          modules,
          cacheEpoch: 1,
          pageSize: 10,
        },
        siteViewModel,
        resolvedLocale: {
          locale: "en",
          strippedPath: "/guestbook",
          hasPrefix: false,
          isDefault: true,
        },
        theme: themeClassic,
        ssrHost: host,
        pluginPage: matched!,
      }),
    );

    expect(html).toContain("Hello Community!");
    expect(html).toContain('data-plugin-header="guestbook"');
    expect(html).toContain('data-rin-island="guestbook:Form"');
    expect(html).toContain("islands-boot.ts");
    expect(html).toContain("theme-classic");

    // Disabling guestbook removes its page, navItem, and header slot cleanly
    await host.reconcile({ ...modules, guestbook: false }, 2);
    const afterDisable = await host.matchAndLoadPage(
      "/guestbook",
      new URL("https://rin.example/guestbook"),
      {} as D1Database,
      siteViewModel as unknown as Record<string, unknown>,
    );
    expect(afterDisable).toBeNull();
    expect(host.getNavItems(siteViewModel).some((n) => n.path === "/guestbook")).toBe(false);
    expect(
      host.renderSlot("header:actions", {
        mode: "home",
        url: new URL("https://rin.example/"),
        site: siteViewModel as unknown as Record<string, unknown>,
        model: {},
        renderIsland: (() => null) as never,
        config: {},
      }).nodes,
    ).toHaveLength(0);
  });

  test("mounts renderer-jsx plugin and serves /_live/boot.js + /_live/batch", async () => {
    const { SsrPluginHost } = await import(
      "../../node_modules/@openrin/web-host/lib/ssr-kernel.js"
    );
    const { default: rendererJsxSsrPlugin } = await import("@openrin/plugin-renderer-jsx/ssr");
    const { handleLiveRequest } = await import(
      "../../node_modules/@openrin/web-host/handlers/live.js"
    );
    const host = new SsrPluginHost([
      { id: "renderer-jsx", defaultEnabled: true, load: () => rendererJsxSsrPlugin },
    ]);
    await host.reconcile({ "renderer-jsx": true } as Record<string, boolean>, 1);
    const renderer = host.kernel.services.get("renderer" as never) as
      | { renderDocument?: unknown }
      | undefined;
    expect(typeof renderer?.renderDocument).toBe("function");

    const mockEnv = {
      DB: {
        prepare: () => ({
          first: async () => ({ count: 42 }),
        }),
      },
    } as never;

    const bootRes = await handleLiveRequest(
      new Request("https://rin.example/_live/boot.js"),
      mockEnv,
    );
    expect(bootRes.status).toBe(200);
    expect(await bootRes.text()).toContain("cf-live");

    const batchRes = await handleLiveRequest(
      new Request("https://rin.example/_live/batch", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          url: "/",
          items: [{ id: "s1", name: "site:stats" }],
        }),
      }),
      mockEnv,
    );
    expect(batchRes.status).toBe(200);
    const json = (await batchRes.json()) as {
      items: Array<{ id: string; status: string; html?: string }>;
    };
    expect(json.items[0]?.status).toBe("ok");
    expect(json.items[0]?.html).toContain('data-count="42"');
  });
});
