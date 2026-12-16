import type { PublicSiteConfig } from "@openrin/contracts/lite";
import {
  fetchEntryPageFast,
  fetchPublishedEntriesBatchFast,
  fetchSiteContextFast,
} from "@openrin/core/fast-reader";
import type {
  ArchivePageViewModel,
  EntryPageViewModel,
  HomePageViewModel,
  ThemeSiteViewModel,
} from "@openrin/theme-sdk";
import { captureCacheVersion, getFreshWarmSite, setWarmSite } from "./isolate-cache.ts";
import {
  buildRenderContextFromSite,
  extractCandidatePath,
  resolveEffectiveSite,
  type WorkerRenderEnv,
} from "./render-context.ts";
import { getSsrPluginHost, type MatchedSsrPage, type SsrPluginHost } from "./ssr-kernel.ts";

type Page =
  | { mode: "home"; model: HomePageViewModel }
  | { mode: "entry"; model: EntryPageViewModel }
  | { mode: "archive"; model: ArchivePageViewModel }
  | { mode: "plugin"; pluginPage: MatchedSsrPage }
  | { mode: "not_found" };

interface RawRoute {
  site: PublicSiteConfig;
  resolve(site: ThemeSiteViewModel): Page;
}

const notFound = { mode: "not_found" } as const;

async function fetchRawRouteData(
  db: D1Database,
  path: string,
  url: URL,
  preloadedSite: PublicSiteConfig,
  ssrHost: SsrPluginHost,
): Promise<RawRoute> {
  const pageMatch = path.match(/^\/page\/([1-9]\d{0,4})$/);

  if (path === "/" || pageMatch || path === "/archive") {
    const batch = await fetchPublishedEntriesBatchFast(db, {
      type: "post",
      preloadedSite,
      contributors: ssrHost.getBatchContributors("entries"),
    });
    return {
      site: batch.site,
      resolve(site) {
        const { locale } = site;
        if (path === "/archive") {
          const { items } = batch.mapEntries(locale, { limit: 500, offset: 0 });
          const byYear = new Map<string, typeof items>();
          for (const item of items) {
            const year = (item.publishedAt ?? item.updatedAt).slice(0, 4) || "Unknown";
            const list = byYear.get(year) ?? [];
            list.push(item);
            byYear.set(year, list);
          }
          const groups = [...byYear.entries()]
            .sort(([a], [b]) => b.localeCompare(a))
            .map(([year, entries]) => ({ year, entries }));
          return { mode: "archive", model: { site, groups } };
        }
        const rawPage = pageMatch ? Number(pageMatch[1]) : Number(url.searchParams.get("page"));
        const page = Number.isSafeInteger(rawPage) && rawPage > 0 ? rawPage : 1;
        const { pageSize } = batch.site;
        const { items, total } = batch.mapEntries(locale, {
          limit: pageSize,
          offset: (page - 1) * pageSize,
        });
        return { mode: "home", model: { site, entries: items, total, page, pageSize } };
      },
    };
  }

  const matchedPluginPage = await ssrHost.matchAndLoadPage(
    path,
    url,
    db,
    preloadedSite as unknown as Record<string, unknown>,
  );
  if (matchedPluginPage) {
    return {
      site: (matchedPluginPage.loaded.site as unknown as PublicSiteConfig) ?? preloadedSite,
      resolve() {
        return { mode: "plugin", pluginPage: matchedPluginPage };
      },
    };
  }

  const match = path.match(/^\/(?:(post)\/)?([^/]+)$/);
  let slug: string | undefined;
  if (match?.[2]) {
    try {
      slug = decodeURIComponent(match[2]);
    } catch {
      // Malformed URL segments fall through to the regular 404 page.
    }
  }

  if (slug) {
    const expectedType = match?.[1] === "post" ? "post" : "page";
    const batch = await fetchEntryPageFast(db, slug, preloadedSite, {
      type: expectedType,
      contributors: ssrHost.getBatchContributors("entry"),
    });
    return {
      site: batch.site,
      resolve(site) {
        const built = batch.buildEntry(site.locale);
        if (!built || built.entry.type !== expectedType) return notFound;
        const { entry, stats, comments } = built;
        return {
          mode: "entry",
          model: { site, entry, stats, comments },
        };
      },
    };
  }

  return { site: preloadedSite, resolve: () => notFound };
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

  const candidatePath = extractCandidatePath(url.pathname);
  let raw = await fetchRawRouteData(db, candidatePath, url, effectiveSite, ssrHost);

  const ctx = await buildRenderContextFromSite(url.pathname, raw.site, workerEnv, ssrHost);
  if (ctx.resolvedLocale.strippedPath !== candidatePath) {
    raw = await fetchRawRouteData(db, ctx.resolvedLocale.strippedPath, url, ctx.site, ssrHost);
  }

  return { ...ctx, ...raw.resolve(ctx.siteViewModel), ssrHost };
}
