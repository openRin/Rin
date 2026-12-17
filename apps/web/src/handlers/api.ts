import {
  createApiApp,
  type RinEnv,
  Router,
  resolveMirrorBucket,
  resolveTaskQueue,
  type ServerEnv,
} from "@openrin/server";
import { THEME_METADATA_LIST } from "../../rin.config.ts";
import { API_AOT_DISPATCH } from "../generated/api-dispatch.ts";
import { BUNDLED_SERVER_PLUGINS, FORCED_MODULE_IDS } from "../generated/server-plugins.ts";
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
        plugins: BUNDLED_SERVER_PLUGINS,
        lockedModuleIds: FORCED_MODULE_IDS,
        aotDispatch: API_AOT_DISPATCH,
        onMirrorSync: async (origin, env, options) => {
          const { createInitialMirrorJob, syncMirrorFull, writeMirrorSyncProgress } = await import(
            "../lib/r2-mirror.ts"
          );
          const mirror = resolveMirrorBucket(env);
          if (options?.background && options.waitUntil && mirror) {
            const job = createInitialMirrorJob();
            await writeMirrorSyncProgress(mirror.bucket, job).catch(() => {});
            options.waitUntil(
              syncMirrorFull(env, origin, { trackProgress: true, startedAt: job.startedAt }).catch(
                () => {},
              ),
            );
            return {
              ok: true,
              scope: "full",
              written: 0,
              deleted: 0,
              purged: 0,
              durationMs: 0,
              accepted: true,
              background: true,
              job,
            };
          }
          const res = await syncMirrorFull(env, origin, {
            trackProgress: Boolean(options?.background),
          });
          return { ...res, background: false };
        },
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
  const cacheScopeHeader = res.headers.get("X-Rin-Cache-Scope");
  if (
    res.ok &&
    method !== "GET" &&
    method !== "HEAD" &&
    method !== "OPTIONS" &&
    !isNonMutatingPublicWrite &&
    cacheScopeHeader !== "none"
  ) {
    invalidateIsolateCaches();
    let nextEpoch: number | undefined;
    let parsedBody: Record<string, unknown> | null = null;
    if (res.headers.get("content-type")?.includes("application/json")) {
      try {
        parsedBody = (await res.clone().json()) as Record<string, unknown>;
        if (typeof parsedBody?.cacheEpoch === "number" && Number.isFinite(parsedBody.cacheEpoch)) {
          nextEpoch = parsedBody.cacheEpoch;
        }
      } catch {
        // Ignore non-JSON bodies
      }
    }
    const waitUntil = ctx?.waitUntil ? (p: Promise<unknown>) => ctx.waitUntil(p) : undefined;
    const origin = env.SITE_ORIGIN?.trim() || new URL(request.url).origin;
    const tasks: Array<Promise<unknown>> = [
      invalidateEdgeEpoch(new URL(request.url).origin, nextEpoch),
    ];
    if (resolveMirrorBucket(env)) {
      const d1Bookmark = res.headers.get("X-D1-Bookmark")?.trim() || undefined;
      const queue = resolveTaskQueue(env);
      if (queue) {
        tasks.push(
          queue.binding
            .send({
              type: "mirror:sync",
              data: {
                origin,
                pathname,
                method,
                cacheScopeHeader,
                parsedBody,
                d1Bookmark,
              },
            })
            .catch(() => {}),
        );
      } else {
        tasks.push(
          (async () => {
            const { classifyMirrorMutation, parseCacheScopeHeader, syncMirrorMutation } =
              await import("../lib/r2-mirror.ts");
            const hint =
              parseCacheScopeHeader(cacheScopeHeader) ??
              classifyMirrorMutation(pathname, method, parsedBody);
            await syncMirrorMutation(env, origin, hint, { d1Bookmark });
          })().catch(() => {}),
        );
      }
    }
    const combined = Promise.all(tasks);
    if (waitUntil) {
      waitUntil(combined);
    } else {
      await combined;
    }
  }
  return res;
}
