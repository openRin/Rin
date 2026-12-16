import type { PublicSiteConfig, RinPluginRuntimeContext } from "@openrin/contracts/lite";
import { parseLockedModuleIds } from "@openrin/core";
import {
  fetchEntryPageFast,
  fetchFriendsPageFast,
  fetchMomentsPageFast,
  fetchPublishedEntriesBatchFast,
  fetchSiteContextFast,
} from "@openrin/core/fast-reader";
import type {
  ArchivePageViewModel,
  EntryPageViewModel,
  FriendsPageViewModel,
  HomePageViewModel,
  MomentsPageViewModel,
  SearchPageViewModel,
  TagDetailPageViewModel,
  TagsPageViewModel,
  ThemeSiteViewModel,
} from "@openrin/theme-sdk";
import { COMMUNITY_MODULES, FORCED_MODULE_IDS } from "../../rin.config.ts";
import {
  captureCacheVersion,
  getFreshWarmSite,
  invalidateIsolateCaches,
  setWarmSite,
} from "./isolate-cache.ts";
import {
  buildRenderContextFromSite,
  extractCandidatePath,
  type WorkerRenderEnv,
} from "./render-context.ts";

type Page =
  | { mode: "home"; model: HomePageViewModel }
  | { mode: "entry"; model: EntryPageViewModel }
  | { mode: "archive"; model: ArchivePageViewModel }
  | { mode: "tags"; model: TagsPageViewModel }
  | { mode: "tag_detail"; model: TagDetailPageViewModel }
  | { mode: "moments"; model: MomentsPageViewModel }
  | { mode: "friends"; model: FriendsPageViewModel }
  | { mode: "search"; model: SearchPageViewModel }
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
  preloadedSite?: PublicSiteConfig,
): Promise<RawRoute> {
  const match = path.match(/^\/(?:(tags|post)\/)?([^/]+)$/);
  let slug: string | undefined;
  if (match?.[2]) {
    try {
      slug = decodeURIComponent(match[2]);
    } catch {
      // Malformed URL segments fall through to the regular 404 page.
    }
  }
  const tagSlug = match?.[1] === "tags" ? slug : undefined;
  if (path === "/" || path === "/archive" || path === "/tags" || tagSlug) {
    const batch = await fetchPublishedEntriesBatchFast(db, {
      type: "post",
      tagSlug,
      preloadedSite,
    });
    return {
      site: batch.site,
      resolve(site) {
        const { locale } = site;
        if (path === "/tags") {
          return { mode: "tags", model: { site, tags: batch.buildTagCounts(locale) } };
        }
        if (tagSlug) {
          const { items: entries } = batch.mapEntries(locale, { limit: 200, offset: 0 });
          if (!batch.tag && !entries.length) return notFound;
          return {
            mode: "tag_detail",
            model: { site, tagSlug, tagName: batch.tag?.name ?? tagSlug, entries },
          };
        }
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
        const rawPage = Number(url.searchParams.get("page"));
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

  if (path === "/moments") {
    const batch = await fetchMomentsPageFast(db, { limit: 50, offset: 0, preloadedSite });
    return {
      site: batch.site,
      resolve(site) {
        if (!site.modules.moments) return notFound;
        const { items, total } = batch.localizeMoments(site.locale);
        return { mode: "moments", model: { site, moments: items, total } };
      },
    };
  }

  if (path === "/friends") {
    const batch = await fetchFriendsPageFast(db, preloadedSite);
    return {
      site: batch.site,
      resolve(site) {
        if (!site.modules.friends) return notFound;
        return {
          mode: "friends",
          model: {
            site,
            friends: batch.friends,
            noticeHtml: batch.site.friendsNoticeHtml || "",
          },
        };
      },
    };
  }

  if (path === "/search") {
    return {
      site: preloadedSite ?? (await fetchSiteContextFast(db)),
      resolve(site) {
        if (!site.modules.search) return notFound;
        return { mode: "search", model: { site, initialQuery: url.searchParams.get("q") ?? "" } };
      },
    };
  }

  if (slug) {
    const expectedType = match?.[1] === "post" ? "post" : "page";
    const batch = await fetchEntryPageFast(db, slug, preloadedSite, { type: expectedType });
    return {
      site: batch.site,
      resolve(site) {
        const built = batch.buildEntry(site.locale);
        if (!built || built.entry.type !== expectedType) return notFound;
        const { entry, stats, comments } = built;
        return {
          mode: "entry",
          model: {
            site,
            entry,
            stats: site.modules.analytics ? stats : { entryId: entry.id, pv: 0, uv: 0 },
            comments: site.modules.comments ? comments : [],
          },
        };
      },
    };
  }

  return { site: preloadedSite ?? (await fetchSiteContextFast(db)), resolve: () => notFound };
}

export type LoadedRoute = Awaited<ReturnType<typeof loadRoute>>;

export async function loadRoute(url: URL, workerEnv: WorkerRenderEnv, d1Bookmark?: string) {
  const cacheVer = captureCacheVersion();
  const warmSite = d1Bookmark ? undefined : (getFreshWarmSite() ?? undefined);
  const db =
    d1Bookmark && typeof workerEnv.DB.withSession === "function"
      ? (workerEnv.DB.withSession(d1Bookmark) as unknown as D1Database)
      : workerEnv.DB;
  const candidatePath = extractCandidatePath(url.pathname);
  let raw = await fetchRawRouteData(db, candidatePath, url, warmSite);
  if (!raw.site.initialized) {
    const lockedIds = parseLockedModuleIds(
      workerEnv.RIN_FORCE_PLUGINS,
      COMMUNITY_MODULES.map((m) => m.manifest),
    );
    for (const id of FORCED_MODULE_IDS) lockedIds.add(id);
    let mutated = false;
    for (const mod of COMMUNITY_MODULES) {
      if (!mod.onBootstrap) continue;
      const enabled = lockedIds.has(mod.manifest.id) || raw.site.modules[mod.manifest.id];
      if (!enabled) continue;
      const res = await mod.onBootstrap({
        db: workerEnv.DB as unknown as RinPluginRuntimeContext["db"],
        env: workerEnv as unknown as Record<string, unknown>,
      });
      if (res?.mutated) mutated = true;
    }
    if (mutated) {
      invalidateIsolateCaches();
      raw = await fetchRawRouteData(db, candidatePath, url);
    }
  }
  if (!warmSite) setWarmSite(raw.site, cacheVer);

  const ctx = await buildRenderContextFromSite(url.pathname, raw.site, workerEnv);
  if (ctx.resolvedLocale.strippedPath !== candidatePath) {
    raw = await fetchRawRouteData(db, ctx.resolvedLocale.strippedPath, url, raw.site);
  }

  return { ...ctx, ...raw.resolve(ctx.siteViewModel) };
}
