import { captureWrites } from "@openrin/blog-core";
import type { MiddlewareHandler } from "@openrin/contracts/router";
import type { ServerEnv } from "@openrin/server";

// The locked entries plugin registers this middleware inside the D1 session, including
// on cold AOT requests. The SDK has already validated and consumed the request body.
export const refineModuleWrites: MiddlewareHandler = async (c, next) => {
  const trace = c.get("writeProvenance") as ServerEnv["Variables"]["writeProvenance"];
  const suppress = captureWrites(trace);
  await next();
  if (c.req.method !== "PATCH" || !c.res.ok) return;
  const input = c.req.valid<{ modules: Record<string, boolean> }>("json");
  const ids = Object.keys(input?.modules ?? {});
  const host = c.get("pluginHost") as ServerEnv["Variables"]["pluginHost"];
  const manifests = host?.getAllManifests();
  if (
    !ids.length ||
    !ids.every((id) => manifests?.find((m) => m.id === id)?.affectsPublicSite === false)
  )
    return;
  suppress((tag) => tag === "site:modules", ["setting:modules.states"]);
};
