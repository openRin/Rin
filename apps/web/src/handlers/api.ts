import { createApiApp, type RinEnv, Router, type ServerEnv } from "@openrin/server";
import { COMMUNITY_MODULES, FORCED_MODULE_IDS, THEME_METADATA_LIST } from "../../rin.config.ts";
import { invalidateEdgeEpoch } from "../lib/edge-cache.ts";
import { invalidateIsolateCaches } from "../lib/isolate-cache.ts";

let apiRouter: Router<ServerEnv> | null = null;

function getApiRouter(): { router: Router<ServerEnv>; bootMs: number } {
  if (!apiRouter) {
    const t0 = performance.now();
    const root = new Router<ServerEnv>();
    root.route(
      "/api",
      createApiApp({
        themes: THEME_METADATA_LIST,
        communityModules: COMMUNITY_MODULES,
        lockedModuleIds: FORCED_MODULE_IDS,
      }),
    );
    apiRouter = root;
    return { router: apiRouter, bootMs: Math.round((performance.now() - t0) * 10) / 10 };
  }
  return { router: apiRouter, bootMs: 0 };
}

export async function handleApiRequest(
  request: Request,
  env: RinEnv,
  ctx?: ExecutionContext,
): Promise<Response> {
  const { router, bootMs } = getApiRouter();
  let res = await router.fetch(request, env, ctx);
  if (bootMs > 0) {
    const headers = new Headers(res.headers);
    headers.append("Server-Timing", `api_boot;dur=${bootMs}`);
    res = new Response(res.body, {
      status: res.status,
      statusText: res.statusText,
      headers,
    });
  }
  const method = request.method;
  const { pathname } = new URL(request.url);
  const isMcpReadOnly = pathname === "/api/mcp" && res.headers.get("X-Rin-Mutated") !== "1";
  const isNonMutatingAuthWrite =
    pathname.startsWith("/api/v1/auth/") && pathname !== "/api/v1/auth/profile";
  const isNonMutatingPublicWrite = isNonMutatingAuthWrite || isMcpReadOnly;
  if (
    res.ok &&
    method !== "GET" &&
    method !== "HEAD" &&
    method !== "OPTIONS" &&
    !isNonMutatingPublicWrite
  ) {
    invalidateIsolateCaches();
    let nextEpoch: number | undefined;
    if (res.headers.get("content-type")?.includes("application/json")) {
      try {
        const body = (await res.clone().json()) as { cacheEpoch?: unknown };
        if (typeof body?.cacheEpoch === "number" && Number.isFinite(body.cacheEpoch)) {
          nextEpoch = body.cacheEpoch;
        }
      } catch {
        // Ignore non-JSON bodies
      }
    }
    const waitUntil = ctx?.waitUntil ? (p: Promise<unknown>) => ctx.waitUntil(p) : undefined;
    const invPromise = invalidateEdgeEpoch(new URL(request.url).origin, nextEpoch, waitUntil, env);
    if (!waitUntil) {
      await invPromise;
    }
  }
  return res;
}
