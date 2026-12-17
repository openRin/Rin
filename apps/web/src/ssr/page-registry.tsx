/** @jsxImportSource @openrin/jsx */
import type { SsrNode } from "@openrin/jsx";
import type { EntryPageSlots, ThemeRenderContext } from "@openrin/theme-sdk";
import { buildAssetNodes, getAssetManifest } from "../lib/asset-manifest.ts";
import type { LoadedRoute } from "../lib/route-loader.ts";
import { HeaderActions } from "./components/HeaderActions.tsx";
import { createIslandTracker } from "./island.tsx";

type RouteMode = LoadedRoute["mode"];
type RouteOf<M extends RouteMode> = Extract<LoadedRoute, { mode: M }>;

interface PageRenderer<M extends RouteMode> {
  prepare?: (route: RouteOf<M>, slots: EntryPageSlots, bodyEndNodes: SsrNode[]) => boolean;
  render: (
    route: RouteOf<M>,
    slots: EntryPageSlots,
    render: ThemeRenderContext,
    url: URL,
    renderIsland: ReturnType<typeof createIslandTracker>["renderIsland"],
  ) => SsrNode;
}

const PAGE_RENDERERS: { [M in RouteMode]: PageRenderer<M> } = {
  plugin: {
    prepare(route, _slots, bodyEndNodes) {
      const { def, loaded } = route.pluginPage;
      const siteRecord = route.siteViewModel as unknown as Record<string, unknown>;
      const prepared = Boolean(def.prepare?.(loaded.data, siteRecord, bodyEndNodes));
      const enhanced = Boolean(def.needsEnhancer?.(loaded.data, siteRecord));
      return prepared || enhanced;
    },
    render: (route, slots, render, url, renderIsland) =>
      route.pluginPage.def.render({
        data: route.pluginPage.loaded.data,
        theme: route.theme as unknown as Record<string, unknown>,
        site: route.siteViewModel as unknown as Record<string, unknown>,
        render: render as unknown as Record<string, unknown>,
        slots: slots as unknown as Record<string, unknown>,
        renderIsland: renderIsland as never,
        url,
      }) as SsrNode,
  },
  not_found: {
    render: (route, slots, render, url) =>
      route.theme.pages.NotFound({
        model: { site: route.siteViewModel, path: url.pathname },
        slots,
        render,
      }),
  },
};

function dispatchPage<M extends RouteMode>(
  renderer: PageRenderer<M>,
  route: RouteOf<M>,
  url: URL,
): SsrNode {
  const { siteViewModel: site, theme, ssrHost } = route;
  const { used, renderIsland } = createIslandTracker();

  const pluginPage = "pluginPage" in route ? route.pluginPage : undefined;
  const pluginDef = pluginPage?.def;
  const pluginLoaded = pluginPage?.loaded;
  const effectiveMode = pluginDef?.mode ?? route.mode;
  const rawSlotModel =
    pluginLoaded?.slotModel ??
    (pluginLoaded?.data && typeof pluginLoaded.data === "object"
      ? (pluginLoaded.data as Record<string, unknown>)
      : {});
  const slotModel: Record<string, unknown> = {
    site: site as unknown as Record<string, unknown>,
    ...rawSlotModel,
  };
  const slotCtx = {
    mode: effectiveMode,
    url,
    site: site as unknown as Record<string, unknown>,
    model: slotModel,
    renderIsland: renderIsland as never,
    config: {},
  };

  const declaredSlots = new Set(pluginDef?.slots ?? []);
  const headerSlot = ssrHost.renderSlot("header:actions", slotCtx);
  const entryMetaSlot = declaredSlots.has("entry:meta")
    ? ssrHost.renderSlot("entry:meta", slotCtx)
    : { nodes: [], needsEnhancer: false };
  const afterContentSlot = declaredSlots.has("entry:after-content")
    ? ssrHost.renderSlot("entry:after-content", slotCtx)
    : { nodes: [], needsEnhancer: false };
  const headExtraSlot = ssrHost.renderSlot("head:extra", slotCtx);
  const bodyEndSlot = ssrHost.renderSlot("body:end", slotCtx);

  const slots: EntryPageSlots = {
    headerActions: (
      <>
        <HeaderActions site={site} showThemeToggle={theme.id !== "classic"} />
        {headerSlot.nodes}
      </>
    ),
    entryMeta: entryMetaSlot.nodes.length > 0 ? entryMetaSlot.nodes : undefined,
    afterContent: afterContentSlot.nodes.length > 0 ? afterContentSlot.nodes : undefined,
  };

  const bodyEndNodes: SsrNode[] = [...bodyEndSlot.nodes];
  const baseEnhancer = renderer.prepare?.(route, slots, bodyEndNodes) ?? false;
  const triggerEnhancer = ssrHost.checkEnhancerTriggers({
    mode: effectiveMode,
    model: slotModel,
    site: site as unknown as Record<string, unknown>,
  });
  const needsEnhancer =
    baseEnhancer ||
    triggerEnhancer ||
    headerSlot.needsEnhancer ||
    entryMetaSlot.needsEnhancer ||
    afterContentSlot.needsEnhancer ||
    headExtraSlot.needsEnhancer ||
    bodyEndSlot.needsEnhancer;

  const activePluginIds = Object.entries(site.modules)
    .filter(([, enabled]) => Boolean(enabled))
    .map(([id]) => id);

  const manifest = getAssetManifest();
  const buildRenderContext = (): ThemeRenderContext => ({
    origin: url.origin,
    pathname: url.pathname,
    ...buildAssetNodes(manifest, theme.id, used, needsEnhancer, activePluginIds),
    headExtra: headExtraSlot.nodes.length > 0 ? headExtraSlot.nodes : undefined,
    bodyEndExtra: bodyEndNodes.length > 0 ? bodyEndNodes : undefined,
  });

  const islandsBeforeRender = used.size;
  let rendered = renderer.render(route, slots, buildRenderContext(), url, renderIsland);
  if (used.size > islandsBeforeRender) {
    rendered = renderer.render(route, slots, buildRenderContext(), url, renderIsland);
  }
  return rendered;
}

export function renderThemeRoute(url: URL, route: LoadedRoute): SsrNode {
  const renderer = PAGE_RENDERERS[route.mode] as PageRenderer<typeof route.mode>;
  return dispatchPage(renderer, route, url);
}
