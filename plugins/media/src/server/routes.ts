import { Router } from "@openrin/contracts/router";
import type { ServerEnv } from "@openrin/server";
import { requirePermission } from "@openrin/server/auth";
import { cacheScopeMiddleware } from "@openrin/server/cache-scope";
import { registerMediaAssetRoutes } from "./routes-assets.ts";
import { registerMediaBlurhashRoutes } from "./routes-blurhash.ts";
import { registerMediaCompressRoutes } from "./routes-compress.ts";
import { registerMediaRewriteRoutes } from "./routes-rewrite.ts";
import { registerMediaPresignRoutes, registerMediaSignedPutRoute } from "./routes-signed.ts";
import { registerMediaUnexpectedRoutes } from "./routes-unexpected.ts";
import { registerMediaUploadRoutes } from "./routes-upload.ts";

export function createMediaRoutes() {
  const app = new Router<ServerEnv>();
  app.use("*", cacheScopeMiddleware("none"));

  registerMediaSignedPutRoute(app);

  const authed = new Router<ServerEnv>();
  authed.use("*", requirePermission("media:upload"));

  registerMediaAssetRoutes(authed);
  registerMediaBlurhashRoutes(authed);
  registerMediaUploadRoutes(authed);
  registerMediaPresignRoutes(authed);
  registerMediaUnexpectedRoutes(authed);
  registerMediaCompressRoutes(authed);
  registerMediaRewriteRoutes(authed);
  app.route("/", authed);

  return app;
}
