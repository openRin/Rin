import { Router } from "@openrin/contracts/router";
import type { ServerEnv } from "@openrin/server";
import { requirePermission } from "@openrin/server/auth";
import { registerManifestRoutes } from "./deploy-manifest-routes.ts";
import { registerSyncRoutes } from "./deploy-sync-routes.ts";

export type { StoredPluginDeployConfig } from "./deploy-store.ts";

export function createPluginDeployRoutes() {
  const app = new Router<ServerEnv>();
  app.use("*", requirePermission("site:manage"));
  app.use("*", async (c, next) => {
    await next();
    if (
      c.req.method !== "GET" &&
      c.req.method !== "HEAD" &&
      !c.res.headers.has("X-Rin-Cache-Scope")
    ) {
      c.header("X-Rin-Cache-Scope", "none");
    }
  });

  registerManifestRoutes(app);
  registerSyncRoutes(app);

  return app;
}
