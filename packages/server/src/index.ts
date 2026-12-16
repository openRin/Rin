import {
  BUILTIN_FEATURE_MANIFESTS,
  type FeatureManifest,
  type RinPluginRuntimeContext,
  type RinPluginScheduledContext,
  type ThemeMetadata,
} from "@openrin/contracts";
import type { ServerEnv } from "./env.ts";
import { handleAppError, localizedErrorPayload } from "./errors.ts";
import { resolveAuthMiddleware } from "./middleware/auth.ts";
import { dynamicCorsMiddleware } from "./middleware/cors.ts";
import { d1SessionMiddleware } from "./middleware/d1-session.ts";
import { isModuleActive, requireFeature } from "./middleware/feature.ts";
import { type MiddlewareHandler, Router } from "./router.ts";
import { createPublicAnalyticsRoutes } from "./routes/analytics-public.ts";
import { createAuthRoutes } from "./routes/auth.ts";
import { createHealthRoutes } from "./routes/health.ts";
import { createPublicRoutes } from "./routes/public.ts";
import { serverTimingMiddleware } from "./timing.ts";

export interface ServerCommunityModule {
  manifest: FeatureManifest;
  createApiRoutes?: () => Router<ServerEnv>;
  apiMiddleware?: MiddlewareHandler<ServerEnv>;
  onBootstrap?: (ctx: RinPluginRuntimeContext) => Promise<{ mutated?: boolean } | undefined>;
  onScheduled?: (
    ctx: RinPluginScheduledContext,
  ) => Promise<{ skipDefault?: boolean; invalidated?: boolean } | undefined>;
}

export interface CreateApiAppOptions {
  themes?: readonly ThemeMetadata[];
  communityModules?: readonly ServerCommunityModule[];
}

export function createApiApp(options: CreateApiAppOptions = {}): Router<ServerEnv> {
  const themes = options.themes ?? [];
  const communityModules = options.communityModules ?? [];
  const moduleManifests: FeatureManifest[] = [
    ...BUILTIN_FEATURE_MANIFESTS,
    ...communityModules.map((mod) => mod.manifest),
  ];
  const app = new Router<ServerEnv>();

  app.use("*", serverTimingMiddleware);
  app.use("*", d1SessionMiddleware);
  app.use("*", dynamicCorsMiddleware);
  app.use("*", resolveAuthMiddleware);

  const bootstrapModules = communityModules.filter((mod) => typeof mod.onBootstrap === "function");
  if (bootstrapModules.length > 0) {
    app.use("*", async (c, next) => {
      for (const mod of bootstrapModules) {
        if (
          await isModuleActive(
            c,
            mod.manifest.id,
            mod.manifest.defaultEnabled,
            Boolean(mod.manifest.locked),
          )
        ) {
          await mod.onBootstrap!({
            db: c.env.DB as unknown as RinPluginRuntimeContext["db"],
            env: c.env as unknown as Record<string, unknown>,
          });
        }
      }
      await next();
    });
  }

  for (const mod of communityModules) {
    if (mod.apiMiddleware) {
      const mw = mod.apiMiddleware;
      app.use("*", async (c, next) => {
        if (
          await isModuleActive(
            c,
            mod.manifest.id,
            mod.manifest.defaultEnabled,
            Boolean(mod.manifest.locked),
          )
        ) {
          const res = await mw(c, next);
          if (res instanceof Response) return res;
          return;
        }
        await next();
        return;
      });
    }
  }
  app.use("*", async (c, next) => {
    const end = c.get("timing").start("handler");
    try {
      await next();
    } finally {
      end();
    }
  });

  app.route("/v1/health", createHealthRoutes());
  app.route("/v1/auth", createAuthRoutes());
  app.route("/v1/analytics", createPublicAnalyticsRoutes());

  app.lazy("/v1/setup", () => import("./routes/setup.ts").then((m) => m.createSetupRoutes()));
  app.lazy("/v1/auth/oauth", () => import("./routes/oauth.ts").then((m) => m.createOAuthRoutes()));
  app.lazy("/v1/tokens", () => import("./routes/tokens.ts").then((m) => m.createTokenRoutes()));
  app.lazy("/v1/users", () => import("./routes/users.ts").then((m) => m.createUserRoutes()));

  app.lazy("/v1/admin/entries", () =>
    import("./routes/entries.ts").then((m) => m.createEntryRoutes()),
  );
  app.lazy("/v1/admin/media", () => import("./routes/media.ts").then((m) => m.createMediaRoutes()));
  app.lazy("/v1/admin/comments", () =>
    import("./routes/comments.ts").then((m) => m.createAdminCommentsRoutes()),
  );
  app.lazy("/v1/admin/friends", () =>
    import("./routes/friends.ts").then((m) => m.createAdminFriendsRoutes()),
  );
  app.lazy("/v1/admin/analytics", () =>
    import("./routes/analytics.ts").then((m) => m.createAdminAnalyticsRoutes()),
  );
  app.lazy("/v1/plugins/analytics-insights", () =>
    import("./plugins/analytics-insights/routes.ts").then((m) => m.createAnalyticsInsightsRoutes()),
  );
  app.lazy("/v1/admin/ai", () => import("./routes/ai.ts").then((m) => m.createAdminAiRoutes()));
  app.lazy("/v1/admin/import", () =>
    import("./routes/importer.ts").then((m) => m.createImporterRoutes()),
  );
  app.lazy("/v1/admin/plugins", () =>
    import("./routes/plugin-deploy.ts").then((m) => m.createPluginDeployRoutes()),
  );
  app.lazy("/v1/admin", () =>
    import("./routes/admin-settings.ts").then((m) =>
      m.createAdminSettingsRoutes(themes, moduleManifests),
    ),
  );

  for (const mod of communityModules) {
    if (mod.createApiRoutes) {
      if (!mod.manifest.locked) {
        const guard = requireFeature(mod.manifest.id, mod.manifest.defaultEnabled);
        app.use(`/v1/plugins/${mod.manifest.id}/*`, guard);
        app.use(`/v1/plugins/${mod.manifest.id}`, guard);
      }
      app.route(`/v1/plugins/${mod.manifest.id}`, mod.createApiRoutes());
    }
  }

  app.lazy("/v1/comments", () =>
    import("./routes/comments.ts").then((m) => m.createPublicCommentsRoutes()),
  );
  app.lazy("/v1/search", () => import("./routes/search.ts").then((m) => m.createSearchRoutes()));
  app.lazy("/v1/moments", () => import("./routes/moments.ts").then((m) => m.createMomentsRoutes()));
  app.lazy("/v1/friends", () =>
    import("./routes/friends.ts").then((m) => m.createPublicFriendsRoutes()),
  );
  app.route("/v1", createPublicRoutes(themes, moduleManifests));
  app.lazy("/mcp", () =>
    import("./routes/mcp.ts").then((m) =>
      m.createMcpRoutes((req, env, execCtx) => app.fetch(req, env, execCtx)),
    ),
  );

  app.notFound((c) =>
    c.json(localizedErrorPayload(c, "NOT_FOUND", "common.endpointNotFound"), 404),
  );
  app.onError(handleAppError);

  return app;
}

export {
  detectCloudflareBindings,
  resolveAnalyticsEngine,
  resolveImagesBinding,
  resolveKvNamespace,
  resolveR2Bucket,
  resolveRateLimiter,
  resolveTaskQueue,
  resolveWorkersAi,
} from "./cf-bindings.ts";
export type { RinEnv, ServerEnv } from "./env.ts";
export { Router } from "./router.ts";
export { createPublicMetaApp } from "./routes/meta.ts";
export { handleQueue, handleScheduled } from "./runtime.ts";
