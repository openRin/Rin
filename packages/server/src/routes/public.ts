import type {
  EntryType,
  FeatureManifest,
  SiteBootstrapResponse,
  ThemeMetadata,
} from "@openrin/contracts";
import {
  type FastBatchContributor,
  fetchEntryPageFast,
  fetchPublishedEntriesBatchFast,
  fetchSiteContextFast,
  parseLockedModuleIds,
  resolveBundledModuleStates,
} from "@openrin/core";
import { normalizeLocaleTag } from "@openrin/i18n/routing";
import type { ServerEnv } from "../env.ts";
import { AppError } from "../errors.ts";
import { Router } from "../router.ts";

export function createPublicSiteRoutes(
  themes: readonly ThemeMetadata[] = [],
  moduleManifests: readonly FeatureManifest[] = [],
  staticLockedIds: readonly string[] = [],
): Router<ServerEnv> {
  const app = new Router<ServerEnv>();
  const themeSig = themes.map((t) => `${t.id}@${t.version}`).join(",");

  app.get("/", async (c) => {
    const rawSite = await fetchSiteContextFast(c.get("rawDb"));
    const lockedIds = parseLockedModuleIds(
      c.env.RIN_FORCE_PLUGINS,
      moduleManifests,
      staticLockedIds,
    );
    const effectiveThemeId =
      themes.find((t) => t.id === rawSite.activeThemeId)?.id ??
      themes[0]?.id ??
      rawSite.activeThemeId;
    const site = {
      ...rawSite,
      activeThemeId: effectiveThemeId,
      modules: resolveBundledModuleStates(rawSite.modules, moduleManifests, lockedIds),
    };
    const lockSig = [...lockedIds].sort().join(",");
    const etag = `W/"site-e${site.cacheEpoch}-${site.initialized ? 1 : 0}-${themeSig}-${lockSig}"`;
    c.header("ETag", etag);
    if (c.req.header("If-None-Match") === etag) {
      return c.body(null, 304);
    }
    const payload: SiteBootstrapResponse = {
      site,
      themes: [...themes],
    };
    if (site.initialized) {
      c.header("Cache-Control", "public, max-age=15, s-maxage=60, stale-while-revalidate=300");
    } else {
      c.header("Cache-Control", "no-store");
    }
    return c.json(payload);
  });

  return app;
}

export function createPublicEntriesRoutes(): Router<ServerEnv> {
  const app = new Router<ServerEnv>();

  app.get("/", async (c) => {
    const rawDb = c.get("rawDb");
    const typeParam = c.req.query("type");
    const type: EntryType = typeParam === "page" ? "page" : "post";
    const limitParam = Number.parseInt(c.req.query("limit") ?? "", 10);
    const offset = Math.max(0, Number.parseInt(c.req.query("offset") ?? "", 10) || 0);
    const tagSlug = c.req.query("tag")?.trim() || undefined;

    const requestedLimit =
      Number.isFinite(limitParam) && limitParam > 0 ? Math.min(50, Math.max(1, limitParam)) : 20;
    const requestedLocale = normalizeLocaleTag(c.req.query("locale")) ?? undefined;

    const host = c.get("pluginHost");
    const contributors = host
      ? ((await host.kernel.events.waterfall(
          "public:entries-contributors",
          [],
        )) as FastBatchContributor[])
      : [];
    const batch = await fetchPublishedEntriesBatchFast(rawDb, {
      type,
      tagSlug,
      contributors,
      pagination: {
        limit: requestedLimit,
        offset,
        ...(requestedLocale ? { locale: requestedLocale } : {}),
      },
    });
    const locale = requestedLocale ?? batch.site.i18n.defaultLocale;
    const result = batch.mapEntries(locale);

    c.header("Cache-Control", "public, max-age=15, s-maxage=60, stale-while-revalidate=300");
    return c.json(result);
  });

  app.get("/:slug", async (c) => {
    const slug = c.req.param("slug");
    const host = c.get("pluginHost");
    const contributors = host
      ? ((await host.kernel.events.waterfall(
          "public:entry-contributors",
          [],
        )) as FastBatchContributor[])
      : [];
    const batch = await fetchEntryPageFast(c.get("rawDb"), slug, undefined, {
      contributors,
    });
    const locale = normalizeLocaleTag(c.req.query("locale")) ?? batch.site.i18n.defaultLocale;
    const built = batch.buildEntry(locale);
    if (!built) {
      throw new AppError("NOT_FOUND", 404, "entries.slugNotFound", { params: { slug } });
    }
    c.header("Cache-Control", "public, max-age=15, s-maxage=60, stale-while-revalidate=300");
    return c.json(built.entry);
  });

  return app;
}

export function createPublicRoutes(
  themes: readonly ThemeMetadata[] = [],
  moduleManifests: readonly FeatureManifest[] = [],
  staticLockedIds: readonly string[] = [],
): Router<ServerEnv> {
  const app = new Router<ServerEnv>();
  app.route("/site", createPublicSiteRoutes(themes, moduleManifests, staticLockedIds));
  app.route("/entries", createPublicEntriesRoutes());
  return app;
}
