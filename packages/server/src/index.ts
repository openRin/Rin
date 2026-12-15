import {
  BUILTIN_FEATURE_MANIFESTS,
  type FeatureManifest,
  type ThemeMetadata,
} from "@rin/contracts";
import { Hono } from "hono";
import type { ServerEnv } from "./env.ts";
import { handleAppError, localizedErrorPayload } from "./errors.ts";
import { resolveAuthMiddleware } from "./middleware/auth.ts";
import { dynamicCorsMiddleware } from "./middleware/cors.ts";
import { d1SessionMiddleware } from "./middleware/d1-session.ts";
import { requireFeature } from "./middleware/feature.ts";
import { createAdminSettingsRoutes } from "./routes/admin-settings.ts";
import { createAdminAiRoutes } from "./routes/ai.ts";
import { createAdminAnalyticsRoutes, createPublicAnalyticsRoutes } from "./routes/analytics.ts";
import { createAuthRoutes } from "./routes/auth.ts";
import { createAdminCommentsRoutes, createPublicCommentsRoutes } from "./routes/comments.ts";
import { createEntryRoutes } from "./routes/entries.ts";
import { createAdminFriendsRoutes, createPublicFriendsRoutes } from "./routes/friends.ts";
import { createHealthRoutes } from "./routes/health.ts";
import { createImporterRoutes } from "./routes/importer.ts";
import { createMcpRoutes } from "./routes/mcp.ts";
import { createMediaRoutes } from "./routes/media.ts";
import { createMomentsRoutes } from "./routes/moments.ts";
import { createOAuthRoutes } from "./routes/oauth.ts";
import { createPublicRoutes } from "./routes/public.ts";
import { createSearchRoutes } from "./routes/search.ts";
import { createSetupRoutes } from "./routes/setup.ts";
import { createTokenRoutes } from "./routes/tokens.ts";
import { createUserRoutes } from "./routes/users.ts";
import { serverTimingMiddleware } from "./timing.ts";

export interface ServerCommunityModule {
  manifest: FeatureManifest;
  createApiRoutes?: () => Hono<ServerEnv>;
}

export interface CreateApiAppOptions {
  themes?: readonly ThemeMetadata[];
  communityModules?: readonly ServerCommunityModule[];
}

export function createApiApp(options: CreateApiAppOptions = {}): Hono<ServerEnv> {
  const themes = options.themes ?? [];
  const communityModules = options.communityModules ?? [];
  const moduleManifests: FeatureManifest[] = [
    ...BUILTIN_FEATURE_MANIFESTS,
    ...communityModules.map((mod) => mod.manifest),
  ];
  const app = new Hono<ServerEnv>();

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

  app.route("/v1/health", createHealthRoutes());
  app.route("/v1/setup", createSetupRoutes());
  app.route("/v1/auth/oauth", createOAuthRoutes());
  app.route("/v1/auth", createAuthRoutes());
  app.route("/v1/tokens", createTokenRoutes());
  app.route("/v1/users", createUserRoutes());

  app.route("/v1/admin/entries", createEntryRoutes());
  app.route("/v1/admin/media", createMediaRoutes());
  app.route("/v1/admin/comments", createAdminCommentsRoutes());
  app.route("/v1/admin/friends", createAdminFriendsRoutes());
  app.route("/v1/admin/analytics", createAdminAnalyticsRoutes());
  app.route("/v1/admin/ai", createAdminAiRoutes());
  app.route("/v1/admin/import", createImporterRoutes());
  app.route("/v1/admin", createAdminSettingsRoutes(themes, moduleManifests));

  for (const mod of communityModules) {
    if (mod.createApiRoutes) {
      const guard = requireFeature(mod.manifest.id, mod.manifest.defaultEnabled);
      app.use(`/v1/plugins/${mod.manifest.id}/*`, guard);
      app.use(`/v1/plugins/${mod.manifest.id}`, guard);
      app.route(`/v1/plugins/${mod.manifest.id}`, mod.createApiRoutes());
    }
  }

  app.route("/v1/comments", createPublicCommentsRoutes());
  app.route("/v1/search", createSearchRoutes());
  app.route("/v1/moments", createMomentsRoutes());
  app.route("/v1/friends", createPublicFriendsRoutes());
  app.route("/v1/analytics", createPublicAnalyticsRoutes());
  app.route("/v1", createPublicRoutes(themes));
  app.route(
    "/mcp",
    createMcpRoutes((req, env, execCtx) => app.fetch(req, env, execCtx)),
  );

  app.notFound((c) =>
    c.json(localizedErrorPayload(c, "NOT_FOUND", "common.endpointNotFound"), 404),
  );
  app.onError(handleAppError);

  return app;
}

export type { RinEnv, ServerEnv, ServerVariables } from "./env.ts";
export { AppError } from "./errors.ts";
export { createPublicMetaApp } from "./routes/meta.ts";
export { enqueueOrRunTask, handleQueue, handleScheduled } from "./runtime.ts";
export { ServerTiming, serverTimingMiddleware, wrapD1WithTiming } from "./timing.ts";
