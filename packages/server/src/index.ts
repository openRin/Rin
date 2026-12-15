import type { ThemeMetadata } from "@rin/contracts";
import { createDb } from "@rin/db";
import { Hono } from "hono";
import type { ServerEnv } from "./env.ts";
import { errorPayload, handleAppError } from "./errors.ts";
import { resolveAuthMiddleware } from "./middleware/auth.ts";
import { dynamicCorsMiddleware } from "./middleware/cors.ts";
import { createAdminSettingsRoutes } from "./routes/admin-settings.ts";
import { createAdminAiRoutes } from "./routes/ai.ts";
import { createAdminAnalyticsRoutes, createPublicAnalyticsRoutes } from "./routes/analytics.ts";
import { createAuthRoutes } from "./routes/auth.ts";
import { createAdminCommentsRoutes, createPublicCommentsRoutes } from "./routes/comments.ts";
import { createEntryRoutes } from "./routes/entries.ts";
import { createAdminFriendsRoutes, createPublicFriendsRoutes } from "./routes/friends.ts";
import { createHealthRoutes } from "./routes/health.ts";
import { createImporterRoutes } from "./routes/importer.ts";
import { createMediaRoutes } from "./routes/media.ts";
import { createMomentsRoutes } from "./routes/moments.ts";
import { createOAuthRoutes } from "./routes/oauth.ts";
import { createPublicRoutes } from "./routes/public.ts";
import { createSearchRoutes } from "./routes/search.ts";
import { createSetupRoutes } from "./routes/setup.ts";
import { createTokenRoutes } from "./routes/tokens.ts";
import { createUserRoutes } from "./routes/users.ts";
import { serverTimingMiddleware } from "./timing.ts";

export interface CreateApiAppOptions {
  themes?: readonly ThemeMetadata[];
}

export function createApiApp(options: CreateApiAppOptions = {}): Hono<ServerEnv> {
  const themes = options.themes ?? [];
  const app = new Hono<ServerEnv>();

  app.use("*", serverTimingMiddleware);

  app.use("*", async (c, next) => {
    c.set("db", createDb(c.get("rawDb")));
    return next();
  });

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
  app.route("/v1/admin", createAdminSettingsRoutes(themes));

  app.route("/v1/comments", createPublicCommentsRoutes());
  app.route("/v1/search", createSearchRoutes());
  app.route("/v1/moments", createMomentsRoutes());
  app.route("/v1/friends", createPublicFriendsRoutes());
  app.route("/v1/analytics", createPublicAnalyticsRoutes());
  app.route("/v1", createPublicRoutes(themes));

  app.notFound((c) => c.json(errorPayload("NOT_FOUND", "API endpoint not found"), 404));
  app.onError(handleAppError);

  return app;
}

export type { RinEnv, ServerEnv, ServerVariables } from "./env.ts";
export { AppError } from "./errors.ts";
export { createPublicMetaApp } from "./routes/meta.ts";
export { enqueueOrRunTask, handleQueue, handleScheduled } from "./runtime.ts";
export { ServerTiming, serverTimingMiddleware, wrapD1WithTiming } from "./timing.ts";
