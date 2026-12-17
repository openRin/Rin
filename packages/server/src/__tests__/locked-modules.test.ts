import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { AdminSettingsResponse, SiteBootstrapResponse } from "@openrin/contracts";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import { hashPassword } from "../crypto.ts";
import { createApiApp, type RegisteredServerPluginEntry, type RinEnv } from "../index.ts";
import { handleEmail, handleScheduled } from "../runtime.ts";
import { createSqliteD1Mock } from "./d1-mock.ts";
import { TEST_BUILTIN_PLUGINS } from "./test-plugins.ts";

function setupLockedModuleServer(
  communityPlugins: readonly RegisteredServerPluginEntry[] = [],
  lockedModuleIds: readonly string[] = [],
  forceEnv?: string,
) {
  const sqlite = new Database(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  for (const file of [
    "0000_init.sql",
    "0001_moment_translations.sql",
    "0002_entry_translation_order.sql",
    "0003_analytics_timeseries.sql",
    "0004_default_show_untranslated.sql",
    "0005_media_variants.sql",
    "0006_plugin_storage.sql",
  ]) {
    sqlite.exec(
      readFileSync(
        resolve(import.meta.dir, `../../../../node_modules/@openrin/db/migrations/${file}`),
        "utf8",
      ),
    );
  }

  const env: RinEnv = {
    DB: createSqliteD1Mock(sqlite),
    RIN_FORCE_PLUGINS: forceEnv,
  };

  const api = createApiApp({
    plugins: TEST_BUILTIN_PLUGINS,
    themes: [
      {
        id: "classic",
        name: "Rin Classic",
        version: "1.0.0",
        description: "Default",
        settingsSchema: [],
      },
    ],
    communityPlugins,
    lockedModuleIds,
  });

  const request = (path: string, init?: RequestInit) =>
    api.fetch(new Request(`https://rin.example${path}`, init), env);

  return { sqlite, env, api, request };
}

describe("@openrin/server forced & locked modules", () => {
  test("enforces static lockedModuleIds & RIN_FORCE_PLUGINS across site, settings ETag, and PATCH /modules", async () => {
    const { sqlite, env, request } = setupLockedModuleServer([], ["comments"]);

    const pwHash = await hashPassword("admin123456");
    sqlite
      .prepare(
        "INSERT INTO users (username, display_name, password_hash, role, status) VALUES ('admin', 'Admin', ?, 'admin', 'active')",
      )
      .run(pwHash);
    sqlite
      .prepare(
        "INSERT INTO site_settings (key, value_json, is_public) VALUES ('site.initialized', 'true', 1), ('modules.states', '{\"comments\":false,\"moments\":false}', 1)",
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

    const settingsRes1 = await request("/v1/admin/settings", {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    expect(settingsRes1.status).toBe(200);
    const etag1 = settingsRes1.headers.get("ETag");
    expect(etag1).toBeTruthy();
    const settingsJson1 = (await settingsRes1.json()) as AdminSettingsResponse;
    expect(settingsJson1.modules.comments).toBe(true);
    expect(settingsJson1.moduleManifests?.find((m) => m.id === "comments")?.locked).toBe(true);

    const disableRes = await request("/v1/admin/modules", {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ modules: { comments: false } }),
    });
    expect(disableRes.status).toBe(403);

    env.RIN_FORCE_PLUGINS = "moments";
    const settingsRes2 = await request("/v1/admin/settings", {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "If-None-Match": etag1!,
      },
    });
    expect(settingsRes2.status).toBe(200);
    expect(settingsRes2.headers.get("ETag")).not.toBe(etag1);
    const settingsJson2 = (await settingsRes2.json()) as AdminSettingsResponse;
    expect(settingsJson2.modules.moments).toBe(true);
    expect(settingsJson2.moduleManifests?.find((m) => m.id === "moments")?.locked).toBe(true);
  });

  test("invokes direct apiMiddleware for locked plugins and auto-invalidates caches on Cron cache.epoch bump", async () => {
    const events: string[] = [];
    const mod: RegisteredServerPluginEntry = {
      id: "test-hook",
      defaultEnabled: true,
      locked: true,
      manifest: {
        id: "test-hook",
        name: "Test Hook",
        description: "Test",
        defaultEnabled: true,
        slots: [],
        community: true,
        locked: true,
      },
      load: () =>
        defineServerPlugin({
          id: "test-hook",
          inject: ["router", "cron"],
          apply(ctx) {
            ctx.onDispose(
              ctx.require("router").use("*", async (c, next) => {
                events.push(`mw:${c.req.path}`);
                if (c.req.path === "/v1/blocked-by-plugin") {
                  return c.json({ blocked: true }, 403);
                }
                await next();
              }),
            );
            ctx.onDispose(
              ctx.require("cron").register("test-hook:cron", async ({ db }) => {
                events.push("scheduled");
                await db
                  .prepare(
                    "INSERT INTO site_settings (key, value_json, is_public) VALUES ('cache.epoch', '2', 1) ON CONFLICT(key) DO UPDATE SET value_json = '5'",
                  )
                  .run();
              }),
            );
          },
        }),
    };

    const { sqlite, env, request } = setupLockedModuleServer([mod], ["test-hook"]);
    sqlite
      .prepare(
        "INSERT INTO site_settings (key, value_json, is_public) VALUES ('cache.epoch', '1', 1)",
      )
      .run();

    const okRes = await request("/v1/health");
    expect(okRes.status).toBe(200);
    const blockedRes = await request("/v1/blocked-by-plugin");
    expect(blockedRes.status).toBe(403);

    const schedRes = await handleScheduled(
      {} as ScheduledController,
      env,
      {} as ExecutionContext,
      [mod],
      ["test-hook"],
    );
    expect(schedRes).toEqual({ invalidated: true, cacheEpoch: 5 });
    expect(events).toEqual(["mw:/v1/health", "mw:/v1/blocked-by-plugin", "scheduled"]);
  });

  test("createApiApp recognizes SSR-only featureManifests & staticLockedIds in PATCH /modules", async () => {
    const sqlite = new Database(":memory:");
    sqlite.exec("PRAGMA foreign_keys = ON;");
    for (const file of [
      "0000_init.sql",
      "0001_moment_translations.sql",
      "0002_entry_translation_order.sql",
      "0003_analytics_timeseries.sql",
      "0004_default_show_untranslated.sql",
      "0005_media_variants.sql",
      "0006_plugin_storage.sql",
    ]) {
      sqlite.exec(
        readFileSync(
          resolve(import.meta.dir, `../../../../node_modules/@openrin/db/migrations/${file}`),
          "utf8",
        ),
      );
    }
    const env: RinEnv = { DB: createSqliteD1Mock(sqlite) };
    const pwHash = await hashPassword("admin123456");
    sqlite
      .prepare(
        "INSERT INTO users (username, display_name, password_hash, role, status) VALUES ('admin', 'Admin', ?, 'admin', 'active')",
      )
      .run(pwHash);

    const api = createApiApp({
      plugins: TEST_BUILTIN_PLUGINS,
      featureManifests: [
        {
          id: "renderer-jsx",
          name: "JSX Edge Renderer",
          description: "SSR-only plugin",
          version: "1.0.0",
          defaultEnabled: true,
          slots: [],
          community: false,
          locked: true,
        },
      ],
      lockedModuleIds: ["renderer-jsx"],
    });
    const request = (path: string, init?: RequestInit) =>
      api.fetch(new Request(`https://rin.example${path}`, init), env);

    const loginRes = await request("/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "admin123456", mode: "token" }),
    });
    const { accessToken } = (await loginRes.json()) as { accessToken: string };

    // 1. Accepting full modules map containing SSR-only locked module succeeds
    const okRes = await request("/v1/admin/modules", {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ modules: { "renderer-jsx": true, moments: false } }),
    });
    expect(okRes.status).toBe(200);
    const okJson = (await okRes.json()) as { modules: Record<string, boolean> };
    expect(okJson.modules["renderer-jsx"]).toBe(true);
    expect(okJson.modules.moments).toBe(false);

    // 2. Attempting to disable SSR-only locked module returns 403 moduleLocked (not 400 unknownModule)
    const lockRes = await request("/v1/admin/modules", {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ modules: { "renderer-jsx": false } }),
    });
    expect(lockRes.status).toBe(403);
    const lockErr = (await lockRes.json()) as { error?: { messageKey?: string } };
    expect(lockErr.error?.messageKey).toBe("settings.moduleLocked");

    // 3. Truly unknown module ID still returns 400 unknownModule
    const unknownRes = await request("/v1/admin/modules", {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ modules: { "nonexistent-plugin": true } }),
    });
    expect(unknownRes.status).toBe(400);
    const unknownErr = (await unknownRes.json()) as { error?: { messageKey?: string } };
    expect(unknownErr.error?.messageKey).toBe("settings.unknownModule");
  });

  test("handleEmail dispatches inbound email to registered email plugins and rejects when none active", async () => {
    const sqlite = new Database(":memory:");
    sqlite.exec("PRAGMA foreign_keys = ON;");
    for (const file of [
      "0000_init.sql",
      "0001_moment_translations.sql",
      "0002_entry_translation_order.sql",
      "0003_analytics_timeseries.sql",
      "0004_default_show_untranslated.sql",
      "0005_media_variants.sql",
      "0006_plugin_storage.sql",
    ]) {
      sqlite.exec(
        readFileSync(
          resolve(import.meta.dir, `../../../../node_modules/@openrin/db/migrations/${file}`),
          "utf8",
        ),
      );
    }
    const env: RinEnv = { DB: createSqliteD1Mock(sqlite) };

    const rejected: string[] = [];
    const received: Array<{ from: string; to: string }> = [];

    const makeMessage = () => ({
      from: "sender@example.com",
      to: "inbox@rin.example",
      headers: new Headers({ subject: "Hello" }),
      raw: new ReadableStream<Uint8Array>({
        start(ctrl) {
          ctrl.enqueue(new TextEncoder().encode("Subject: Hello\r\n\r\nBody"));
          ctrl.close();
        },
      }),
      rawSize: 22,
      setReject(reason: string) {
        rejected.push(reason);
      },
      async forward() {},
    });

    // 1. No email plugin registered -> rejects cleanly
    const unhandled = await handleEmail(makeMessage(), env, {} as ExecutionContext, []);
    expect(unhandled.handled).toBe(false);
    expect(rejected).toEqual(["Recipient address not configured"]);

    // 2. Registered email plugin receives message
    const emailPlugin: RegisteredServerPluginEntry = {
      id: "test-email",
      defaultEnabled: true,
      locked: true,
      manifest: {
        id: "test-email",
        name: "Test Email",
        description: "",
        version: "1.0.0",
        defaultEnabled: true,
        slots: [],
        community: true,
        locked: true,
      },
      load: () =>
        defineServerPlugin({
          id: "test-email",
          inject: ["email"],
          apply(ctx) {
            ctx.onDispose(
              ctx.require("email").register("test-email:rx", ({ message }) => {
                received.push({ from: message.from, to: message.to });
              }),
            );
          },
        }),
    };
    const handled = await handleEmail(makeMessage(), env, {} as ExecutionContext, [emailPlugin]);
    expect(handled.handled).toBe(true);
    expect(received).toEqual([{ from: "sender@example.com", to: "inbox@rin.example" }]);
  });
});
