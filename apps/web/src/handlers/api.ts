import type { MirrorSyncHandler } from "@openrin/plugin-r2-mirror/types";
import {
  createApiApp,
  type RinEnv,
  Router,
  resolveMirrorBucket,
  resolveTaskQueue,
  type ServerEnv,
} from "@openrin/server";
import { requireTaskQueue } from "@openrin/server/task-queue";
import { THEME_METADATA_LIST } from "../../rin.config.ts";
import { API_AOT_DISPATCH } from "../generated/api-dispatch.ts";
import {
  BUNDLED_FEATURE_MANIFESTS,
  BUNDLED_SERVER_PLUGINS,
  FORCED_MODULE_IDS,
} from "../generated/server-plugins.ts";
import { invalidateEdgeEpoch } from "../lib/edge-cache.ts";
import { invalidateIsolateCaches } from "../lib/isolate-cache.ts";
import {
  classifyMirrorMutation,
  markMirrorDirty,
  parseCacheScopeHeader,
} from "../lib/r2-mirror.ts";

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
        featureManifests: BUNDLED_FEATURE_MANIFESTS,
        lockedModuleIds: FORCED_MODULE_IDS,
        aotDispatch: API_AOT_DISPATCH,
        onKernelInit(kernel) {
          const mirrorSync: MirrorSyncHandler = async (origin, env, options) => {
            const { createInitialMirrorJob, writeMirrorSyncProgress } = await import(
              "../lib/r2-mirror.ts"
            );
            const mirror = resolveMirrorBucket(env);
            if (!mirror) {
              return {
                ok: true,
                scope: "full",
                written: 0,
                deleted: 0,
                purged: 0,
                durationMs: 0,
                skipped: true,
              };
            }
            const queue = requireTaskQueue(env);
            const job = createInitialMirrorJob();
            await writeMirrorSyncProgress(mirror.bucket, job).catch(() => {});
            await queue.binding.send({
              type: "mirror:sync",
              data: {
                origin,
                pathname: "/api/v1/admin/mirror/sync",
                method: "POST",
                cacheScopeHeader: "full",
                trackProgress: Boolean(options?.background ?? true),
                startedAt: job.startedAt,
              },
            });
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
          };
          kernel.provide("mirrorSync" as never, mirrorSync as never);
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
    const requestOrigin = new URL(request.url).origin;
    const origin = env.SITE_ORIGIN?.trim() || requestOrigin;
    await invalidateEdgeEpoch(requestOrigin, nextEpoch);
    if (origin !== requestOrigin) {
      await invalidateEdgeEpoch(origin, nextEpoch);
    }
    const mirror = resolveMirrorBucket(env);
    if (mirror && res.headers.get("X-Rin-Mirror-Deferred") !== "1") {
      const hint =
        parseCacheScopeHeader(cacheScopeHeader) ??
        classifyMirrorMutation(pathname, method, parsedBody);
      if (
        hint.scope === "full" &&
        pathname !== "/api/v1/admin/mirror/sync" &&
        pathname !== "/api/v1/plugins/demo-mode/seed"
      ) {
        await markMirrorDirty(mirror.bucket, `${method} ${pathname}`).catch(() => {});
        const headers = new Headers(res.headers);
        headers.set("X-Rin-Mirror-Rebuild-Required", "1");
        res = new Response(res.body, {
          status: res.status,
          statusText: res.statusText,
          headers,
        });
      } else if (hint.scope !== "none") {
        const d1Bookmark = res.headers.get("X-D1-Bookmark")?.trim() || undefined;
        const queue = resolveTaskQueue(env);
        if (queue) {
          await queue.binding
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
            .catch(() => {});
        }
      }
    }
  }
  return res;
}
