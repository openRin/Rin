import type { ThemeMetadata } from "@rin/contracts";
import { createDb } from "@rin/db";
import { Hono } from "hono";
import type { ServerEnv } from "./env.ts";
import { errorPayload, handleAppError } from "./errors.ts";
import { resolveAuthMiddleware } from "./middleware/auth.ts";
import { dynamicCorsMiddleware } from "./middleware/cors.ts";
import { createAdminSettingsRoutes } from "./routes/admin-settings.ts";
import { createAuthRoutes } from "./routes/auth.ts";
import { createEntryRoutes } from "./routes/entries.ts";
import { createHealthRoutes } from "./routes/health.ts";
import { createMediaRoutes } from "./routes/media.ts";
import { createOAuthRoutes } from "./routes/oauth.ts";
import { createPublicRoutes } from "./routes/public.ts";
import { createSetupRoutes } from "./routes/setup.ts";
import { createTokenRoutes } from "./routes/tokens.ts";
import { createUserRoutes } from "./routes/users.ts";

export interface CreateApiAppOptions {
  themes?: readonly ThemeMetadata[];
}

export function createApiApp(options: CreateApiAppOptions = {}): Hono<ServerEnv> {
  const themes = options.themes ?? [];
  const app = new Hono<ServerEnv>();

  app.use("*", async (c, next) => {
    c.set("db", createDb(c.env.DB));
    return next();
  });

  app.use("*", dynamicCorsMiddleware);
  app.use("*", resolveAuthMiddleware);

  app.route("/v1/health", createHealthRoutes());
  app.route("/v1/setup", createSetupRoutes());
  app.route("/v1/auth/oauth", createOAuthRoutes());
  app.route("/v1/auth", createAuthRoutes());
  app.route("/v1/tokens", createTokenRoutes());
  app.route("/v1/users", createUserRoutes());
  app.route("/v1/admin/entries", createEntryRoutes());
  app.route("/v1/admin/media", createMediaRoutes());
  app.route("/v1/admin", createAdminSettingsRoutes(themes));
  app.route("/v1", createPublicRoutes(themes));

  app.notFound((c) => c.json(errorPayload("NOT_FOUND", "API endpoint not found"), 404));
  app.onError(handleAppError);

  return app;
}

export type { RinEnv, ServerEnv, ServerVariables } from "./env.ts";
export { AppError } from "./errors.ts";
export { createPublicMetaApp } from "./routes/meta.ts";
export { enqueueOrRunTask, handleQueue, handleScheduled } from "./runtime.ts";
