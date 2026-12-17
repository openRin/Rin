import type { SiteBootstrapResponse } from "@openrin/contracts";
import { fetchSiteContextFast, parseLockedModuleIds, resolveModuleStates } from "@openrin/core";
import type { RinEnv } from "@openrin/server";
import { THEME_METADATA_LIST } from "../../rin.config.ts";
import { BUNDLED_SERVER_PLUGINS, FORCED_MODULE_IDS } from "../generated/server-plugins.ts";

const MODULE_MANIFESTS = BUNDLED_SERVER_PLUGINS.map((p) => p.manifest);
const EXTRA_MANIFESTS = MODULE_MANIFESTS.filter((m) => m.community);
const THEME_SIG = THEME_METADATA_LIST.map((t) => `${t.id}@${t.version}`).join(",");

/**
 * Ultra-light standalone handler for `GET /api/v1/site` without booting ServerPluginHost.
 */
export async function handleSiteFastRequest(request: Request, env: RinEnv): Promise<Response> {
  const rawSite = await fetchSiteContextFast(env.DB);
  const lockedIds = parseLockedModuleIds(
    env.RIN_FORCE_PLUGINS,
    MODULE_MANIFESTS,
    FORCED_MODULE_IDS,
  );
  const site = {
    ...rawSite,
    modules: resolveModuleStates(rawSite.modules, EXTRA_MANIFESTS, lockedIds),
  };
  const lockSig = [...lockedIds].sort().join(",");
  const etag = `W/"site-e${site.cacheEpoch}-${site.initialized ? 1 : 0}-${THEME_SIG}-${lockSig}"`;

  const headers = new Headers({
    ETag: etag,
    "Cache-Control": site.initialized
      ? "public, max-age=15, s-maxage=60, stale-while-revalidate=300"
      : "no-store",
  });
  if (request.headers.get("If-None-Match") === etag) {
    return new Response(null, { status: 304, headers });
  }

  const payload: SiteBootstrapResponse = {
    site,
    themes: [...THEME_METADATA_LIST],
  };
  return Response.json(payload, { headers });
}
