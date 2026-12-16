import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { AdminSettingsResponse, SiteBootstrapResponse } from "@openrin/contracts";
import { hashPassword } from "../crypto.ts";
import {
  createApiApp,
  handleScheduled,
  type RinEnv,
  type ServerCommunityModule,
} from "../index.ts";
import { createSqliteD1Mock } from "./d1-mock.ts";

function setupLockedModuleServer(communityModules: readonly ServerCommunityModule[] = []) {
  const sqlite = new Database(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  for (const file of [
    "0000_init.sql",
    "0001_moment_translations.sql",
    "0002_entry_translation_order.sql",
    "0003_analytics_timeseries.sql",
    "0004_default_show_untranslated.sql",
    "0005_media_variants.sql",
  ]) {
    sqlite.exec(readFileSync(resolve(import.meta.dir, `../../../db/migrations/${file}`), "utf8"));
  }

  const env: RinEnv = {
    DB: createSqliteD1Mock(sqlite),
    RIN_FORCE_PLUGINS: "comments",
  };

  const api = createApiApp({
    themes: [
      {
        id: "classic",
        name: "Rin Classic",
        version: "1.0.0",
        description: "Default",
        settingsSchema: [],
      },
    ],
    communityModules,
  });

  const request = (path: string, init?: RequestInit) =>
    api.fetch(new Request(`https://rin.example${path}`, init), env);

  return { sqlite, env, api, request };
}

describe("@openrin/server forced & locked modules", () => {
  test("enforces RIN_FORCE_PLUGINS in site bootstrap, admin settings, and PATCH /modules", async () => {
    const { sqlite, request } = setupLockedModuleServer();

    const pwHash = await hashPassword("admin123456");
    sqlite
      .prepare(
        "INSERT INTO users (username, display_name, password_hash, role, status) VALUES ('admin', 'Admin', ?, 'admin', 'active')",
      )
      .run(pwHash);
    sqlite
      .prepare(
        "INSERT INTO site_settings (key, value_json, is_public) VALUES ('site.initialized', 'true', 1), ('modules.states', '{\"comments\":false}', 1)",
      )
      .run();

    const siteRes = await request("/v1/site");
    expect(siteRes.status).toBe(200);
    const siteJson = (await siteRes.json()) as SiteBootstrapResponse;
    expect(siteJson.site.modules.comments).toBe(true);

    const loginRes = await request("/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "admin123456", mode: "token" }),
    });
    const { accessToken } = (await loginRes.json()) as { accessToken: string };

    const settingsRes = await request("/v1/admin/settings", {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    expect(settingsRes.status).toBe(200);
    const settingsJson = (await settingsRes.json()) as AdminSettingsResponse;
    expect(settingsJson.modules.comments).toBe(true);
    expect(settingsJson.moduleManifests?.find((m) => m.id === "comments")?.locked).toBe(true);

    const disableRes = await request("/v1/admin/modules", {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ modules: { comments: false } }),
    });
    expect(disableRes.status).toBe(403);
  });

  test("invokes community module onBootstrap, apiMiddleware, and onScheduled hooks", async () => {
    const events: string[] = [];
    const mod: ServerCommunityModule = {
      manifest: {
        id: "test-hook",
        name: "Test Hook",
        description: "Test",
        defaultEnabled: true,
        slots: [],
        community: true,
        locked: true,
      },
      async onBootstrap() {
        events.push("bootstrap");
      },
      async apiMiddleware(c, next) {
        events.push(`mw:${c.req.path}`);
        if (c.req.path === "/v1/blocked-by-plugin") {
          return c.json({ blocked: true }, 403);
        }
        await next();
      },
      async onScheduled() {
        events.push("scheduled");
        return { skipDefault: true };
      },
    };

    const { env, request } = setupLockedModuleServer([mod]);
    const okRes = await request("/v1/health");
    expect(okRes.status).toBe(200);
    const blockedRes = await request("/v1/blocked-by-plugin");
    expect(blockedRes.status).toBe(403);

    await handleScheduled({} as ScheduledController, env, {} as ExecutionContext, [mod]);
    expect(events).toEqual([
      "bootstrap",
      "mw:/v1/health",
      "bootstrap",
      "mw:/v1/blocked-by-plugin",
      "scheduled",
    ]);
  });
});
