import { fetchSiteContextFast } from "@openrin/blog-core";
import type { SiteBootstrapResponse } from "@openrin/contracts";
import { parseLockedModuleIds, resolveBundledModuleStates } from "@openrin/core";
import type { RinEnv } from "@openrin/server";
import { THEME_METADATA_LIST } from "../../rin.config.ts";
import { BUNDLED_FEATURE_MANIFESTS, FORCED_MODULE_IDS } from "../generated/server-plugins.ts";
import { matchesIfNoneMatch } from "../lib/edge-cache.ts";

const THEME_SIG = THEME_METADATA_LIST.map((t) => `${t.id}@${t.version}`).join(",");

/**
 * Ultra-light standalone handler for `GET /api/v1/site` without booting ServerPluginHost.
 */
export async function handleSiteFastRequest(request: Request, env: RinEnv): Promise<Response> {
  const rawSite = await fetchSiteContextFast(env.DB);
  const lockedIds = parseLockedModuleIds(
    env.RIN_FORCE_PLUGINS,
    BUNDLED_FEATURE_MANIFESTS,
    FORCED_MODULE_IDS,
  );
  const effectiveThemeId =
    THEME_METADATA_LIST.find((t) => t.id === rawSite.activeThemeId)?.id ??
    THEME_METADATA_LIST[0]?.id ??
    rawSite.activeThemeId;
  const site = {
    ...rawSite,
    activeThemeId: effectiveThemeId,
    modules: resolveBundledModuleStates(rawSite.modules, BUNDLED_FEATURE_MANIFESTS, lockedIds),
  };
  const lockSig = [...lockedIds].sort().join(",");
  const etag = `W/"site-e${site.cacheEpoch}-${site.initialized ? 1 : 0}-${THEME_SIG}-${lockSig}"`;

  const headers = new Headers({
    ETag: etag,
    "Cache-Control": site.initialized
      ? "public, max-age=15, s-maxage=60, stale-while-revalidate=300"
      : "no-store",
  });
  if (matchesIfNoneMatch(request.headers.get("If-None-Match"), etag)) {
    return new Response(null, { status: 304, headers });
  }
  if (request.method === "HEAD") {
    headers.set("Content-Type", "application/json; charset=utf-8");
    return new Response(null, { status: 200, headers });
  }

  const payload: SiteBootstrapResponse = {
    site,
    themes: [...THEME_METADATA_LIST],
  };
  return Response.json(payload, { headers });
}
