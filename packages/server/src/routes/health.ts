import type { HealthResponse } from "@openrin/contracts";
import { SETTING_KEYS } from "@openrin/core";
import type { ServerEnv } from "../env.ts";
import { Router } from "../router.ts";
import { resolveR2Bucket } from "../storage.ts";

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

    const payload: HealthResponse = {
      ok: dbOk,
      initialized,
      version: "1.0.0",
      embeddedAdminEnabled: c.env.RIN_DISABLE_EMBEDDED_ADMIN !== "true",
      bindings: {
        db: dbOk,
        r2: Boolean(resolveR2Bucket(c.env)),
        queue: Boolean(c.env.TASK_QUEUE),
      },
    };

    return c.json(payload, dbOk ? 200 : 503);
  });

  return app;
}
