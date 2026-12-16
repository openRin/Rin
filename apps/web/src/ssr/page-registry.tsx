/** @jsxImportSource @openrin/theme-sdk */
import {
  type EntryPageSlots,
  type FriendsPageSlots,
  raw,
  type SearchPageSlots,
  type SsrNode,
  type ThemeRenderContext,
} from "@openrin/theme-sdk";
import { COMMUNITY_MODULES } from "../../rin.config.ts";
import { buildAssetNodes, getAssetManifest } from "../lib/asset-manifest.ts";
import type { LoadedRoute } from "../lib/route-loader.ts";
import { HeaderActions } from "./components/HeaderActions.tsx";
import { StaticComments } from "./components/StaticComments.tsx";
import { createIslandTracker } from "./island.tsx";

type RouteMode = LoadedRoute["mode"];
type RouteOf<M extends RouteMode> = Extract<LoadedRoute, { mode: M }>;

interface PageRenderer<M extends RouteMode> {
  prepare?: (
    route: RouteOf<M>,
    slots: EntryPageSlots & FriendsPageSlots & SearchPageSlots,
    renderIsland: ReturnType<typeof createIslandTracker>["renderIsland"],
    bodyEndNodes: SsrNode[],
  ) => boolean;
  render: (
    route: RouteOf<M>,
    slots: EntryPageSlots & FriendsPageSlots & SearchPageSlots,
    render: ThemeRenderContext,
    url: URL,
  ) => SsrNode;
}

const PAGE_RENDERERS: { [M in RouteMode]: PageRenderer<M> } = {
  home: {
    render: (route, slots, render) => route.theme.pages.Home({ model: route.model, slots, render }),
  },
  entry: {
    prepare(route, slots, renderIsland, bodyEndNodes) {
      const { siteViewModel: site, model } = route;
      const { entry, stats, comments } = model;
      const { locale, t, modules } = site;
      const { hasCode } = entry.features;
      const hasImages = entry.features.hasImages || entry.renderedHtml.includes("<img");

      if (modules.analytics) {
        const template = t("entry.viewsLabel", { pv: "__PV__", uv: "__UV__" });
        slots.entryMeta = (
          <span data-rin-visit-entry={entry.id} data-views-template={`· ${template}`}>
            · {t("entry.viewsLabel", { pv: stats.pv, uv: stats.uv })}
          </span>
        );
      }

      if (modules.comments) {
        slots.afterContent = StaticComments({
          entryId: entry.id,
          comments,
          locale,
          turnstileSiteKey: route.site.turnstileSiteKey,
          t,
          renderIsland,
        });
      }

      if (hasCode || hasImages) {
        bodyEndNodes.push(
          <div
            hidden
            data-rin-prose-enhance=""
            data-copy-label={t("entry.copyCode")}
            data-copied-label={t("entry.copiedCode")}
            data-has-code={hasCode}
            data-has-images={hasImages}
          />,
        );
      }

      return modules.analytics || hasCode || hasImages;
    },
    render: (route, slots, render) =>
      route.theme.pages.Entry({ model: route.model, slots, render }),
  },
  archive: {
    render: (route, slots, render) =>
      route.theme.pages.Archive({ model: route.model, slots, render }),
  },
  tags: {
    render: (route, slots, render) => route.theme.pages.Tags({ model: route.model, slots, render }),
  },
  tag_detail: {
    render: (route, slots, render) =>
      route.theme.pages.TagDetail({ model: route.model, slots, render }),
  },
  moments: {
    prepare(route, _slots, _renderIsland, bodyEndNodes) {
      const hasImages = route.model.moments.some(
        (m) => m.media.length > 0 || m.renderedHtml.includes("<img"),
      );
      if (hasImages) {
        bodyEndNodes.push(<div hidden data-rin-prose-enhance="" data-has-images="" />);
      }
      return hasImages;
    },
    render: (route, slots, render) =>
      route.theme.pages.Moments({ model: route.model, slots, render }),
  },
  friends: {
    prepare(route, slots, renderIsland) {
      slots.friendApply = renderIsland({
        name: "FriendApply",
        hydrate: "idle",
        props: {
          locale: route.siteViewModel.locale,
          turnstileSiteKey: route.site.turnstileSiteKey ?? "",
        },
      });
      return false;
    },
    render: (route, slots, render) =>
      route.theme.pages.Friends({ model: route.model, slots, render }),
  },
  search: {
    prepare(route, slots, renderIsland) {
      const { siteViewModel: site, model } = route;
      slots.searchIsland = renderIsland({
        name: "Search",
        props: {
          locale: site.locale,
          defaultLocale: site.defaultLocale,
          initialQuery: model.initialQuery,
        },
      });
      return false;
    },
    render: (route, slots, render) =>
      route.theme.pages.Search({ model: route.model, slots, render }),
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
  const { siteViewModel: site, theme } = route;
  const { used, renderIsland } = createIslandTracker();
  const slots: EntryPageSlots & FriendsPageSlots & SearchPageSlots = {
    headerActions: <HeaderActions site={site} showThemeToggle={theme.id !== "classic"} />,
  };

  const bodyEndNodes: SsrNode[] = [];
  const needsPathVisitBeacon =
    route.mode !== "not_found" &&
    site.modules["analytics-insights"] !== false &&
    (route.mode !== "entry" || !site.modules.analytics);
  const needsEnhancer =
    (renderer.prepare?.(route, slots, renderIsland, bodyEndNodes) ?? false) || needsPathVisitBeacon;
  const activeCommunity = COMMUNITY_MODULES.filter((mod) => site.modules[mod.manifest.id]);
  const htmlCtx = {
    siteName: site.siteName,
    locale: site.locale,
    pathname: url.pathname,
  };
  const headExtraParts = activeCommunity
    .map((mod) => mod.headHtml?.(htmlCtx))
    .filter((chunk): chunk is string => Boolean(chunk));
  if (needsPathVisitBeacon) {
    const safePath = url.pathname.replace(/["&<>]/g, "");
    headExtraParts.push(`<meta name="rin-visit-path" content="${safePath}" />`);
  }
  const bodyEndExtraParts = activeCommunity
    .map((mod) => mod.bodyEndHtml?.(htmlCtx))
    .filter((chunk): chunk is string => Boolean(chunk));

  const bodyEndExtra =
    bodyEndExtraParts.length > 0 || bodyEndNodes.length > 0 ? (
      <>
        {bodyEndExtraParts.length > 0 ? raw(bodyEndExtraParts.join("\n")) : null}
        {bodyEndNodes}
      </>
    ) : undefined;

  const render: ThemeRenderContext = {
    origin: url.origin,
    pathname: url.pathname,
    ...buildAssetNodes(
      getAssetManifest(),
      theme.id,
      used,
      needsEnhancer,
      activeCommunity.map((m) => m.manifest.id),
    ),
    headExtra: headExtraParts.length > 0 ? raw(headExtraParts.join("\n")) : undefined,
    bodyEndExtra,
  };

  return renderer.render(route, slots, render, url);
}

export function renderThemeRoute(url: URL, route: LoadedRoute): SsrNode {
  const renderer = PAGE_RENDERERS[route.mode] as PageRenderer<typeof route.mode>;
  return dispatchPage(renderer, route, url);
}
