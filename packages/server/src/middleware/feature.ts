import { DirectDataProvider } from "@rin/core";
import type { MiddlewareHandler } from "hono";
import type { ServerEnv } from "../env.ts";
import { AppError } from "../errors.ts";

export function requireFeature(
  featureId: string,
  defaultEnabled = false,
): MiddlewareHandler<ServerEnv> {
  return async (c, next) => {
    const provider = new DirectDataProvider(c.get("db"));
    const site = await provider.getSiteContext();
    const enabled = site.modules[featureId] ?? defaultEnabled;
    if (!enabled) {
      throw new AppError("MODULE_DISABLED", 403, `Feature module "${featureId}" is disabled`);
    }
    return next();
  };
}
