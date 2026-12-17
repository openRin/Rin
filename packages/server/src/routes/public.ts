import type { FeatureManifest, SiteBootstrapResponse, ThemeMetadata } from "@openrin/contracts";
import {
  fetchSiteContextFast,
  parseLockedModuleIds,
  resolveBundledModuleStates,
} from "@openrin/core";
import type { ServerEnv } from "../env.ts";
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
