import { createApiApp, type RinEnv } from "@rin/server";
import { Hono } from "hono";
import { COMMUNITY_MODULES, THEME_METADATA_LIST } from "../../rin.config.ts";
import { invalidateEdgeEpoch } from "../lib/edge-cache.ts";
import { invalidateIsolateCaches } from "../lib/isolate-cache.ts";

let apiRouter: Hono<{ Bindings: RinEnv }> | null = null;

function getApiRouter(): { router: Hono<{ Bindings: RinEnv }>; bootMs: number } {
  if (!apiRouter) {
    const t0 = performance.now();
    const root = new Hono<{ Bindings: RinEnv }>();
    root.route(
      "/api",
      createApiApp({ themes: THEME_METADATA_LIST, communityModules: COMMUNITY_MODULES }),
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
  const isNonMutatingPublicWrite =
    pathname.startsWith("/api/v1/analytics/") ||
    pathname.startsWith("/api/v1/auth/") ||
    isMcpReadOnly;
  if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS" && !isNonMutatingPublicWrite) {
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
    const waitUntilFn =
      ctx && typeof ctx.waitUntil === "function"
        ? (p: Promise<unknown>) => ctx.waitUntil(p)
        : undefined;
    invalidateEdgeEpoch(new URL(request.url).origin, nextEpoch, waitUntilFn);
  }
  return res;
}
