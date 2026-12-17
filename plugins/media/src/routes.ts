import { Router } from "@openrin/contracts/router";
import type { ServerEnv } from "@openrin/server";
import { requirePermission } from "@openrin/server/auth";
import { cacheScopeMiddleware } from "@openrin/server/cache-scope";
import { registerMediaAssetRoutes } from "./routes-assets.ts";
import { registerMediaCompressRoutes } from "./routes-compress.ts";
import { registerMediaUnexpectedRoutes } from "./routes-unexpected.ts";
import { registerMediaUploadRoutes } from "./routes-upload.ts";

export function createMediaRoutes() {
  const app = new Router<ServerEnv>();
  app.use("*", requirePermission("media:upload"));
  app.use("*", cacheScopeMiddleware("none"));

  registerMediaAssetRoutes(app);
  registerMediaUploadRoutes(app);
  registerMediaUnexpectedRoutes(app);
  registerMediaCompressRoutes(app);

  return app;
}
