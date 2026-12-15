/** @jsxImportSource hono/jsx */
import type { RinEnv } from "@rin/server";
import {
  type EntryPageSlots,
  type FriendsPageSlots,
  renderHtmlDocument,
  type SearchPageSlots,
  type SsrNode,
  type ThemeRenderContext,
} from "@rin/theme-sdk";
import { buildAssetNodes, getAssetManifest } from "../lib/asset-manifest.ts";
import { applyPublicPageHeaders } from "../lib/render-context.ts";
import { loadRoute } from "../lib/route-loader.ts";
import { HeaderActions } from "./components/HeaderActions.tsx";
import { StaticComments } from "./components/StaticComments.tsx";
import { createIslandTracker } from "./island.tsx";

function renderPage(url: URL, route: Awaited<ReturnType<typeof loadRoute>>): SsrNode {
  const { siteViewModel: site, theme, mode } = route;
  const { locale, t, modules } = site;
  const { used, renderIsland } = createIslandTracker();
  const slots: EntryPageSlots & FriendsPageSlots & SearchPageSlots = {
    headerActions: (
      <HeaderActions site={site} showThemeToggle={theme.id !== "classic" && theme.id !== "shiue"} />
    ),
  };
  let needsEnhancer = false;

  if (mode === "entry") {
    const { entry, stats, comments } = route.model;
    const { hasCode, hasImages } = entry.features;
    needsEnhancer = modules.analytics || hasCode || hasImages;
    if (modules.analytics) {
      const template = t("entry.viewsLabel", { pv: "__PV__", uv: "__UV__" });
      slots.entryMeta = (
        <span data-rin-visit-entry={entry.id} data-views-template={`· ${template}`}>
          · {t("entry.viewsLabel", { pv: stats.pv, uv: stats.uv })}
        </span>
      );
    }

    // Register the comments island before computing preloads, ahead of Hono's lazy JSX render.
    slots.afterContent = [
      modules.comments && StaticComments({ entryId: entry.id, comments, locale, t, renderIsland }),
      (hasCode || hasImages) && (
        <div
          hidden
          data-rin-prose-enhance=""
          data-rin-copy-label={hasCode ? "" : undefined}
          data-rin-lightbox={hasImages ? "" : undefined}
          data-copy-label={t("entry.copyCode")}
          data-copied-label={t("entry.copiedCode")}
          data-has-code={hasCode}
          data-has-images={hasImages}
        />
      ),
    ];
  } else if (mode === "friends") {
    slots.friendApply = renderIsland({ name: "FriendApply", hydrate: "idle", props: { locale } });
  } else if (mode === "search") {
    slots.searchIsland = renderIsland({
      name: "Search",
      props: { locale, defaultLocale: site.defaultLocale, initialQuery: route.model.initialQuery },
    });
  }

  const render: ThemeRenderContext = {
    origin: url.origin,
    pathname: url.pathname,
    ...buildAssetNodes(getAssetManifest(), theme.id, used, needsEnhancer),
  };
  const { pages } = theme;
  switch (mode) {
    case "home":
      return pages.Home({ model: route.model, slots, render });
    case "entry":
      return pages.Entry({ model: route.model, slots, render });
    case "archive":
      return pages.Archive({ model: route.model, slots, render });
    case "tags":
      return pages.Tags({ model: route.model, slots, render });
    case "tag_detail":
      return pages.TagDetail({ model: route.model, slots, render });
    case "moments":
      return pages.Moments({ model: route.model, slots, render });
    case "friends":
      return pages.Friends({ model: route.model, slots, render });
    case "search":
      return pages.Search({ model: route.model, slots, render });
    case "not_found":
      return pages.NotFound({ model: { site, path: url.pathname }, slots, render });
  }
}

export async function handleSsrRequest(
  request: Request,
  env: RinEnv,
  _ctx?: ExecutionContext,
): Promise<Response> {
  const url = new URL(request.url);
  const route = await loadRoute(url, env);
  const html = await renderHtmlDocument(renderPage(url, route));
  const headers = new Headers({ "Content-Type": "text/html; charset=utf-8" });
  const missing = route.mode === "not_found";
  if (missing) headers.set("Cache-Control", "no-store");
  else applyPublicPageHeaders(headers, route.site.initialized, route.site.cacheEpoch);
  return new Response(html, { status: missing ? 404 : 200, headers });
}
