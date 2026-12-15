import type { FeatureId } from "@rin/contracts";
import { DirectDataProvider } from "@rin/core";
import type { MiddlewareHandler } from "hono";
import type { ServerEnv } from "../env.ts";
import { AppError } from "../errors.ts";

export function requireFeature(featureId: FeatureId): MiddlewareHandler<ServerEnv> {
  return async (c, next) => {
    const provider = new DirectDataProvider(c.get("db"));
    const site = await provider.getSiteContext();
    if (!site.modules[featureId]) {
      throw new AppError("MODULE_DISABLED", 403, `Feature module "${featureId}" is disabled`);
    }
    return next();
  };
}
