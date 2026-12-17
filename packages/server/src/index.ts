import type { FeatureManifest, Permission, ThemeMetadata } from "@openrin/contracts";
import { hasPermission } from "@openrin/core";
import { EdgeD1Driver } from "@openrin/edge-core/drivers";
import { normalizePrimaryD1Env, resolvePrimaryD1 } from "./cf-bindings.ts";
import type { RinEnv, ServerEnv } from "./env.ts";
import { AppError, handleAppError, localizedErrorPayload } from "./errors.ts";
import { requireAuth, resolveAuthMiddleware } from "./middleware/auth.ts";
import { dynamicCorsMiddleware } from "./middleware/cors.ts";
import { d1SessionMiddleware } from "./middleware/d1-session.ts";
import {
  type AotPluginDispatch,
  attachHostToApp,
  type RegisteredServerPluginEntry,
  ServerPluginHost,
} from "./plugin-host.ts";
import { Router } from "./router.ts";
import { serverTimingMiddleware } from "./timing.ts";

export interface CreateApiAppOptions {
  themes?: readonly ThemeMetadata[];
  plugins?: readonly RegisteredServerPluginEntry[];
  communityPlugins?: readonly RegisteredServerPluginEntry[];
  featureManifests?: readonly FeatureManifest[];
  lockedModuleIds?: readonly string[];
  aotDispatch?: AotPluginDispatch;
  onMirrorSync?: (
    origin: string,
    env: RinEnv,
    options?: { background?: boolean },
  ) => Promise<Record<string, unknown>>;
}

export function createApiApp(options: CreateApiAppOptions = {}): Router<ServerEnv> {
  const themes = options.themes ?? [];
  const staticLockedIds = options.lockedModuleIds ?? [];
  const app = new Router<ServerEnv>();
  const allPlugins = [...(options.plugins ?? []), ...(options.communityPlugins ?? [])];

  const host = new ServerPluginHost(
    app,
    undefined as unknown as D1Database,
    allPlugins,
    staticLockedIds,
    options.aotDispatch,
  );
  host.kernel.provide("internalFetch", (req, env, execCtx) =>
    app.fetch(req, env as RinEnv, execCtx as ExecutionContext),
  );
  attachHostToApp(app, host);
  const serverManifests = host.getAllManifests();
  const seenManifestIds = new Set(serverManifests.map((m) => m.id));
  const moduleManifests: FeatureManifest[] = [...serverManifests];
  for (const manifest of options.featureManifests ?? []) {
    if (!seenManifestIds.has(manifest.id)) {
      seenManifestIds.add(manifest.id);
      moduleManifests.push(manifest);
    }
  }

  app.beforeDispatch((c, path) => {
    const resolvedEnv = normalizePrimaryD1Env(c.env);
    c.set("pluginHost", host);
    const db = resolvedEnv?.DB ?? resolvePrimaryD1(resolvedEnv)?.binding;
    if (!db) {
      return;
    }
    return host.reconcileForPath(path, resolvedEnv, db);
  });

  app.use("*", serverTimingMiddleware);
  app.use("*", d1SessionMiddleware);
  app.use("*", dynamicCorsMiddleware);
  app.use("*", resolveAuthMiddleware);
  app.use("*", async (c, next) => {
    const end = c.get("timing").start("handler");
    try {
      await next();
    } finally {
      end();
    }
  });

  app.lazy("/v1/health", () => import("./routes/health.ts").then((m) => m.createHealthRoutes()));

  app.lazy("/v1/admin/resources", async () =>
    host.resources.createRouter<ServerEnv>({
      getDb: (c) => new EdgeD1Driver(c.get("rawDb")),
      requireAuth: requireAuth,
      checkPermission: (c, perm) => {
        const user = c.get("user");
        if (!user || !hasPermission(user.role, perm as Permission)) {
          throw new AppError("FORBIDDEN", 403, "common.insufficientPermissions");
        }
      },
      onInvalidateTags: async () => {
        await host.state.bumpCacheEpoch();
      },
    }),
  );
  app.lazy("/v1/admin/plugins", () =>
    import("./routes/plugin-deploy.ts").then((m) => m.createPluginDeployRoutes()),
  );
  app.lazy("/v1/admin/plugins", () =>
    import("./routes/admin-plugins-runtime.ts").then((m) =>
      m.createAdminPluginRuntimeRoutes(host, themes, moduleManifests, staticLockedIds),
    ),
  );
  app.lazy("/v1/admin/settings", () =>
    import("./routes/admin-settings.ts").then((m) =>
      m.createAdminSettingsRoutes(themes, moduleManifests, staticLockedIds, host),
    ),
  );
  app.lazy("/v1/admin/mirror", () =>
    import("./routes/admin-mirror.ts").then((m) => m.createAdminMirrorRoutes(options.onMirrorSync)),
  );
  app.lazy("/v1/admin", () =>
    import("./routes/admin-system.ts").then((m) =>
      m.createAdminSystemRoutes(themes, moduleManifests, staticLockedIds, host),
    ),
  );

  app.lazy("/v1/site", () =>
    import("./routes/public.ts").then((m) =>
      m.createPublicSiteRoutes(themes, moduleManifests, staticLockedIds),
    ),
  );
  app.lazy("/v1/entries", () =>
    import("./routes/public.ts").then((m) => m.createPublicEntriesRoutes()),
  );

  app.notFound(async (c) =>
    c.json(await localizedErrorPayload(c, "NOT_FOUND", "common.endpointNotFound"), 404),
  );
  app.onError(handleAppError);

  return app;
}

export {
  detectCloudflareBindings,
  normalizePrimaryD1Env,
  type ResolvedD1Binding,
  resolveAllD1Bindings,
  resolveAnalyticsEngine,
  resolveImagesBinding,
  resolveMirrorBucket,
  resolvePrimaryD1,
  resolveR2Bucket,
  resolveRateLimiter,
  resolveTaskQueue,
  resolveWorkersAi,
} from "./cf-bindings.ts";
export type { RinEnv, ServerEnv } from "./env.ts";
export {
  type AotPluginDispatch,
  getHostForApp,
  invalidateServerPluginSnapshot,
  type RegisteredServerPluginEntry,
  ServerPluginHost,
} from "./plugin-host.ts";
export { Router } from "./router.ts";
