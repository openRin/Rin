import { createApiApp, type RinEnv } from "@rin/server";
import { Hono } from "hono";
import { THEME_METADATA_LIST } from "../../rin.config.ts";
import { invalidateEdgeEpoch } from "../lib/edge-cache.ts";
import { invalidateIsolateCaches } from "../lib/isolate-cache.ts";

let apiRouter: Hono<{ Bindings: RinEnv }> | null = null;

function getApiRouter(): Hono<{ Bindings: RinEnv }> {
  if (!apiRouter) {
    const root = new Hono<{ Bindings: RinEnv }>();
    root.route("/api", createApiApp({ themes: THEME_METADATA_LIST }));
    apiRouter = root;
  }
  return apiRouter;
}

export async function handleApiRequest(
  request: Request,
  env: RinEnv,
  ctx?: ExecutionContext,
): Promise<Response> {
  const res = await getApiRouter().fetch(request, env, ctx);
  const method = request.method;
  const { pathname } = new URL(request.url);
  const isNonMutatingPublicWrite =
    pathname.startsWith("/api/v1/analytics/") || pathname.startsWith("/api/v1/auth/");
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
