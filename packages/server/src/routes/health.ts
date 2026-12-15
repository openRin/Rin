import type { HealthResponse } from "@rin/contracts";
import { SETTING_KEYS } from "@rin/core";
import { siteSettings } from "@rin/db";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import type { ServerEnv } from "../env.ts";
import { resolveR2Bucket } from "../storage.ts";

export function createHealthRoutes() {
  const app = new Hono<ServerEnv>();

  app.get("/", async (c) => {
    let dbOk = false;
    let initialized = false;

    try {
      const db = c.get("db");
      const rows = await db
        .select({ valueJson: siteSettings.valueJson })
        .from(siteSettings)
        .where(eq(siteSettings.key, SETTING_KEYS.SITE_INITIALIZED))
        .limit(1);
      dbOk = true;
      initialized = rows[0]?.valueJson === "true";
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
