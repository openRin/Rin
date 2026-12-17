import type { ServerEnv } from "../env.ts";
import type { MiddlewareHandler } from "../router.ts";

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
