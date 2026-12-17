export * from "./ai-provider.ts";
export { translateWithAi } from "./ai-translate.ts";
export {
  cancelBatchTranslateJob,
  readBatchTranslateJob,
  startBatchTranslateJob,
  translateEntryToLocale,
} from "./ai-translate-entry.ts";
export * from "./cf-bindings.ts";
export * from "./crypto.ts";
export type { RinEnv, ServerEnv } from "./env.ts";
export * from "./errors.ts";
export * from "./image-mime.ts";
export * from "./mcp/tools.ts";
export * from "./media-compress.ts";
export * from "./media-upload.ts";
export * from "./media-usage.ts";
export * from "./middleware/auth.ts";
export { invalidateCorsOriginsCache } from "./middleware/cors.ts";
export { invalidateFeatureStatesCache, requireFeature } from "./middleware/feature.ts";
export * from "./middleware/internal-context.ts";
export { rateLimit } from "./middleware/rate-limit.ts";
export { GitHubOAuthProvider } from "./oauth/github.ts";
export {
  getHostForApp,
  invalidateServerPluginSnapshot,
  type RegisteredServerPluginEntry,
  ServerPluginHost,
} from "./plugin-host.ts";
export {
  deleteCookie,
  getCookie,
  Router,
  type RouterContext,
  type RouterExecutionContext,
  setCookie,
} from "./router.ts";
export {
  type BackgroundTaskPayload,
  enqueueOrRunTask,
  enqueueOrRunTaskBatch,
  type WaitUntilContext,
} from "./runtime.ts";
export * from "./runtime-caches.ts";
export * from "./services/importer-archive.ts";
export * from "./services/importer-entries.ts";
export * from "./settings-store.ts";
export * from "./storage.ts";
export * from "./turnstile.ts";
export * from "./utils.ts";

import type { ServerEnv } from "./env.ts";
import type { MiddlewareHandler } from "./router.ts";

export function cacheScopeMiddleware(scope: string): MiddlewareHandler<ServerEnv> {
  return async (c, next) => {
    await next();
    if (
      c.req.method !== "GET" &&
      c.req.method !== "HEAD" &&
      !c.res.headers.has("X-Rin-Cache-Scope")
    ) {
      c.header("X-Rin-Cache-Scope", scope);
    }
  };
}
