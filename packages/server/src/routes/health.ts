import type { HealthResponse } from "@openrin/contracts";
import { SETTING_KEYS } from "@openrin/core";
import { detectCloudflareBindings, resolveMirrorBucket } from "../cf-bindings.ts";
import type { ServerEnv } from "../env.ts";
import { Router } from "../router.ts";

export function createHealthRoutes() {
  const app = new Router<ServerEnv>();

  app.get("/", async (c) => {
    let dbOk = false;
    let initialized = false;

    try {
      const row = await c
        .get("db")
        .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
        .bind(SETTING_KEYS.SITE_INITIALIZED)
        .first<{ value_json?: string }>();
      dbOk = true;
      initialized = row?.value_json === "true";
    } catch {
      dbOk = false;
    }

    const detected = detectCloudflareBindings(c.env);
    const mirror = resolveMirrorBucket(c.env);

    const payload: HealthResponse = {
      ok: dbOk,
      initialized,
      version: "1.0.0",
      embeddedAdminEnabled: c.env.RIN_DISABLE_EMBEDDED_ADMIN !== "true",
      bindings: {
        db: dbOk,
        r2: Boolean(detected.r2),
        siteMirror: Boolean(mirror),
        queue: Boolean(detected.queue),
        images: Boolean(detected.images),
        rateLimiter: Boolean(detected.rateLimiter),
        ai: Boolean(detected.ai),
        analyticsEngine: Boolean(detected.analyticsEngine),
      },
      bindingNames: {
        r2: detected.r2?.bindingName ?? null,
        siteMirror: mirror?.bindingName ?? null,
        queue: detected.queue?.bindingName ?? null,
        images: detected.images?.bindingName ?? null,
        rateLimiter: detected.rateLimiter?.bindingName ?? null,
        ai: detected.ai?.bindingName ?? null,
        analyticsEngine: detected.analyticsEngine?.bindingName ?? null,
      },
    };

    return c.json(payload, dbOk ? 200 : 503);
  });

  return app;
}
