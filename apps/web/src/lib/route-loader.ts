import type { PublicSiteConfig } from "@rin/contracts/lite";
import {
  fetchEntryPageFast,
  fetchFriendsPageFast,
  fetchMomentsPageFast,
  fetchPublishedEntriesBatchFast,
  fetchSiteContextFast,
} from "@rin/core/fast-reader";
import type {
  ArchivePageViewModel,
  EntryPageViewModel,
  FriendsPageViewModel,
  HomePageViewModel,
  MomentsPageViewModel,
  SearchPageViewModel,
  TagDetailPageViewModel,
  TagsPageViewModel,
} from "@rin/theme-sdk";
import { captureCacheVersion, getFreshWarmSite, setWarmSite } from "./isolate-cache.ts";
import {
  buildRenderContextFromSite,
  extractCandidatePath,
  type WorkerRenderEnv,
} from "./render-context.ts";

export type RouteMode =
  | "home"
  | "entry"
  | "archive"
  | "tags"
  | "tag_detail"
  | "moments"
  | "friends"
  | "search"
  | "not_found";

interface RawRouteFetchResult {
  site: PublicSiteConfig;
  resolve: (ctx: Awaited<ReturnType<typeof buildRenderContextFromSite>>) => {
    mode: RouteMode;
    homeModel: HomePageViewModel | null;
    entryModel: EntryPageViewModel | null;
    archiveModel: ArchivePageViewModel | null;
    tagsModel: TagsPageViewModel | null;
    tagDetailModel: TagDetailPageViewModel | null;
    momentsModel: MomentsPageViewModel | null;
    friendsModel: FriendsPageViewModel | null;
    searchModel: SearchPageViewModel | null;
  };
}

function emptyModels() {
  return {
    homeModel: null as HomePageViewModel | null,
    entryModel: null as EntryPageViewModel | null,
    archiveModel: null as ArchivePageViewModel | null,
    tagsModel: null as TagsPageViewModel | null,
    tagDetailModel: null as TagDetailPageViewModel | null,
    momentsModel: null as MomentsPageViewModel | null,
    friendsModel: null as FriendsPageViewModel | null,
    searchModel: null as SearchPageViewModel | null,
  };
}

async function fetchRawRouteData(
  db: D1Database,
  path: string,
  url: URL,
  preloadedSite?: PublicSiteConfig,
): Promise<RawRouteFetchResult> {
  const postMatch = path.match(/^\/post\/([^/]+)$/);
  const tagMatch = path.match(/^\/tags\/([^/]+)$/);
  const pageMatch = path !== "/" && !path.includes("/", 1) ? path.match(/^\/([^/]+)$/) : null;

  if (path === "/") {
    const rawPage = Number.parseInt(url.searchParams.get("page") ?? "1", 10);
    const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;
    const batch = await fetchPublishedEntriesBatchFast(db, { type: "post", preloadedSite });
    return {
      site: batch.site,
      resolve(ctx) {
        const result = batch.mapEntries(ctx.resolvedLocale.locale, {
          limit: ctx.site.pageSize,
          offset: (page - 1) * ctx.site.pageSize,
        });
        return {
          ...emptyModels(),
          mode: "home",
          homeModel: {
            site: ctx.siteViewModel,
            entries: result.items,
            total: result.total,
            page,
            pageSize: ctx.site.pageSize,
          },
        };
      },
    };
  }

  if (path === "/archive") {
    const batch = await fetchPublishedEntriesBatchFast(db, { type: "post", preloadedSite });
    return {
      site: batch.site,
      resolve(ctx) {
        const result = batch.mapEntries(ctx.resolvedLocale.locale, { limit: 500, offset: 0 });
        const byYear = new Map<string, typeof result.items>();
        for (const item of result.items) {
          const year = (item.publishedAt ?? item.updatedAt).slice(0, 4) || "Unknown";
          const list = byYear.get(year) ?? [];
          list.push(item);
          byYear.set(year, list);
        }
        return {
          ...emptyModels(),
          mode: "archive",
          archiveModel: {
            site: ctx.siteViewModel,
            groups: [...byYear.entries()]
              .sort((a, b) => b[0].localeCompare(a[0]))
              .map(([year, entries]) => ({ year, entries })),
          },
        };
      },
    };
  }

  if (path === "/tags") {
    const batch = await fetchPublishedEntriesBatchFast(db, { type: "post", preloadedSite });
    return {
      site: batch.site,
      resolve(ctx) {
        return {
          ...emptyModels(),
          mode: "tags",
          tagsModel: {
            site: ctx.siteViewModel,
            tags: batch.buildTagCounts(ctx.resolvedLocale.locale),
          },
        };
      },
    };
  }

  if (tagMatch?.[1]) {
    const slug = decodeURIComponent(tagMatch[1]);
    const batch = await fetchPublishedEntriesBatchFast(db, {
      type: "post",
      tagSlug: slug,
      preloadedSite,
    });
    return {
      site: batch.site,
      resolve(ctx) {
        const entriesRes = batch.mapEntries(ctx.resolvedLocale.locale, { limit: 200, offset: 0 });
        if (!batch.tag && entriesRes.items.length === 0) {
          return { ...emptyModels(), mode: "not_found" };
        }
        return {
          ...emptyModels(),
          mode: "tag_detail",
          tagDetailModel: {
            site: ctx.siteViewModel,
            tagSlug: slug,
            tagName: batch.tag?.name ?? slug,
            entries: entriesRes.items,
          },
        };
      },
    };
  }

  if (path === "/moments") {
    const batch = await fetchMomentsPageFast(db, { limit: 50, offset: 0, preloadedSite });
    return {
      site: batch.site,
      resolve(ctx) {
        if (!ctx.site.modules.moments) return { ...emptyModels(), mode: "not_found" };
        const res = batch.localizeMoments(ctx.resolvedLocale.locale);
        return {
          ...emptyModels(),
          mode: "moments",
          momentsModel: {
            site: ctx.siteViewModel,
            moments: res.items,
            total: res.total,
          },
        };
      },
    };
  }

  if (path === "/friends") {
    const batch = await fetchFriendsPageFast(db, preloadedSite);
    return {
      site: batch.site,
      resolve(ctx) {
        if (!ctx.site.modules.friends) return { ...emptyModels(), mode: "not_found" };
        return {
          ...emptyModels(),
          mode: "friends",
          friendsModel: {
            site: ctx.siteViewModel,
            friends: batch.friends,
          },
        };
      },
    };
  }

  if (path === "/search") {
    const site = preloadedSite ?? (await fetchSiteContextFast(db));
    return {
      site,
      resolve(ctx) {
        if (!ctx.site.modules.search) return { ...emptyModels(), mode: "not_found" };
        return {
          ...emptyModels(),
          mode: "search",
          searchModel: {
            site: ctx.siteViewModel,
            initialQuery: url.searchParams.get("q") ?? "",
          },
        };
      },
    };
  }

  if (postMatch?.[1] || pageMatch?.[1]) {
    const slug = decodeURIComponent((postMatch?.[1] ?? pageMatch?.[1])!);
    const expectedType = postMatch?.[1] ? "post" : "page";
    const batch = await fetchEntryPageFast(db, slug, preloadedSite);
    return {
      site: batch.site,
      resolve(ctx) {
        const built = batch.buildEntry(ctx.resolvedLocale.locale);
        if (!built || built.entry.type !== expectedType) {
          return { ...emptyModels(), mode: "not_found" };
        }
        return {
          ...emptyModels(),
          mode: "entry",
          entryModel: {
            site: ctx.siteViewModel,
            entry: built.entry,
            stats: ctx.site.modules.analytics
              ? built.stats
              : { entryId: built.entry.id, pv: 0, uv: 0 },
            comments: ctx.site.modules.comments ? built.comments : [],
          },
        };
      },
    };
  }

  const site = preloadedSite ?? (await fetchSiteContextFast(db));
  return {
    site,
    resolve: () => ({ ...emptyModels(), mode: "not_found" }),
  };
}

export async function loadCatchAllRoute(url: URL, workerEnv: WorkerRenderEnv) {
  const cacheVer = captureCacheVersion();
  const warmSite = getFreshWarmSite() ?? undefined;
  const candidatePath = extractCandidatePath(url.pathname);

  let raw = await fetchRawRouteData(workerEnv.DB, candidatePath, url, warmSite);
  setWarmSite(raw.site, cacheVer);

  const ctx = await buildRenderContextFromSite(url.pathname, raw.site, workerEnv);
  if (ctx.resolvedLocale.strippedPath !== candidatePath) {
    raw = await fetchRawRouteData(workerEnv.DB, ctx.resolvedLocale.strippedPath, url, raw.site);
  }

  return {
    ...ctx,
    ...raw.resolve(ctx),
  };
}
