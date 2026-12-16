import type { UpdateSiteSettingsInput } from "@openrin/contracts";
import type { ServerEnv } from "../env.ts";
import { AppError } from "../errors.ts";
import type { MiddlewareHandler } from "../router.ts";
import { isDemoMode } from "./config.ts";

const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

const BLOCKED_DEMO_WRITE_RE =
  /(?:^|\/api)\/v1\/(?:setup(?:\/|$)|auth\/profile(?:\/|$)|users(?:\/|$)|tokens(?:\/|$)|admin\/(?:plugins|import|media|ai)(?:\/|$))/;

export function createDemoGuardMiddleware(): MiddlewareHandler<ServerEnv> {
  return async (c, next) => {
    if (!isDemoMode(c.env) || READ_METHODS.has(c.req.method)) {
      await next();
      return;
    }
    const { pathname } = new URL(c.req.url);
    if (BLOCKED_DEMO_WRITE_RE.test(pathname)) {
      throw new AppError("FORBIDDEN", 403, "demo.actionDisabled");
    }
    await next();
  };
}

export function assertSafeDemoSettingsPatch(
  env: ServerEnv["Bindings"],
  input: UpdateSiteSettingsInput,
): void {
  if (!isDemoMode(env)) {
    return;
  }
  if (
    input.corsOrigins !== undefined ||
    input.oauth !== undefined ||
    input.storage !== undefined ||
    input.ai !== undefined ||
    input.webhook !== undefined ||
    input.turnstile !== undefined
  ) {
    throw new AppError("FORBIDDEN", 403, "demo.sensitiveSettingsDisabled");
  }
}
