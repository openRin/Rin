import { fetchSiteContextFast } from "@openrin/blog-core/fast-reader";
import type { PublicSiteConfig } from "@openrin/contracts/lite";
import { captureCacheVersion, getFreshWarmSite, setWarmSite } from "./isolate-cache.ts";
import {
  buildRenderContextFromSite,
  resolveEffectiveSite,
  type WorkerRenderEnv,
} from "./render-context.ts";
import { getSsrPluginHost, type MatchedSsrPage, type SsrPluginHost } from "./ssr-kernel.ts";

type Page = { mode: "plugin"; pluginPage: MatchedSsrPage } | { mode: "not_found" };

async function fetchRawRouteData(
  db: D1Database,
  path: string,
  url: URL,
  preloadedSite: PublicSiteConfig,
  ssrHost: SsrPluginHost,
  locale?: PublicSiteConfig["i18n"]["defaultLocale"],
): Promise<{ site: PublicSiteConfig; page: Page }> {
  const matchedPluginPage = await ssrHost.matchAndLoadPage(
    path,
    url,
    db,
    preloadedSite as unknown as Record<string, unknown>,
    locale,
  );
  if (matchedPluginPage) {
    return {
      site: (matchedPluginPage.loaded.site as unknown as PublicSiteConfig) ?? preloadedSite,
      page: { mode: "plugin", pluginPage: matchedPluginPage },
    };
  }

  return { site: preloadedSite, page: { mode: "not_found" } };
}

export type LoadedRoute = Awaited<ReturnType<typeof loadRoute>>;

export async function loadRoute(
  url: URL,
  workerEnv: WorkerRenderEnv,
  d1Bookmark?: string,
  ssrHost: SsrPluginHost = getSsrPluginHost(),
) {
  const cacheVer = captureCacheVersion();
  const warmSite = d1Bookmark ? undefined : (getFreshWarmSite() ?? undefined);
  const db =
    d1Bookmark && typeof workerEnv.DB.withSession === "function"
      ? (workerEnv.DB.withSession(d1Bookmark) as unknown as D1Database)
      : workerEnv.DB;

  const baseSite = warmSite ?? (await fetchSiteContextFast(db));
  if (!warmSite) setWarmSite(baseSite, cacheVer);
  const effectiveSite = await resolveEffectiveSite(baseSite, workerEnv, ssrHost);

  const ctx = await buildRenderContextFromSite(
    url.pathname,
    effectiveSite,
    workerEnv,
    ssrHost,
    true,
  );
  const raw = await fetchRawRouteData(
    db,
    ctx.resolvedLocale.strippedPath,
    url,
    ctx.site,
    ssrHost,
    ctx.siteViewModel.locale,
  );

  return { ...ctx, site: raw.site, ...raw.page, ssrHost };
}
