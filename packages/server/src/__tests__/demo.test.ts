import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { AuthTokenResponse, HealthResponse, SetupStatusResponse } from "@openrin/contracts";
import { ensureDemoSeeded, resetDemoDatabase } from "../demo/seed.ts";
import { createApiApp, handleScheduled, type RinEnv } from "../index.ts";
import { createSqliteD1Mock } from "./d1-mock.ts";

const MIGRATION_FILES = [
  "0000_init.sql",
  "0001_moment_translations.sql",
  "0002_entry_translation_order.sql",
  "0003_analytics_timeseries.sql",
  "0004_default_show_untranslated.sql",
  "0005_media_variants.sql",
];

function setupDemoTestServer() {
  const sqlite = new Database(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  for (const file of MIGRATION_FILES) {
    sqlite.exec(readFileSync(resolve(import.meta.dir, `../../../db/migrations/${file}`), "utf8"));
  }

  const env: RinEnv = {
    DB: createSqliteD1Mock(sqlite),
    RIN_DEMO_MODE: "true",
    JWT_SECRET: "demo-test-signing-secret-1234",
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
  });

  const request = (path: string, init?: RequestInit) =>
    api.fetch(new Request(`https://demo.openrin.org${path}`, init), env);

  return { sqlite, env, api, request };
}

describe("@openrin/server demo mode", () => {
  test("auto-seeds on setup/status, exposes health demoMode, and is idempotent", async () => {
    const { env, request, sqlite } = setupDemoTestServer();

    const statusRes = await request("/v1/setup/status");
    expect(statusRes.status).toBe(200);
    const statusJson = (await statusRes.json()) as SetupStatusResponse;
    expect(statusJson.initialized).toBe(true);
    expect(statusJson.demo).toEqual({
      enabled: true,
      username: "demo",
      password: "demo1234",
      resetInterval: "hourly",
    });

    const healthRes = await request("/v1/health");
    expect(healthRes.status).toBe(200);
    const healthJson = (await healthRes.json()) as HealthResponse;
    expect(healthJson.ok).toBe(true);
    expect(healthJson.initialized).toBe(true);
    expect(healthJson.demoMode).toBe(true);

    const repeatSeed = await ensureDemoSeeded(env.DB, env);
    expect(repeatSeed).toBe(false);

    const postCount = sqlite
      .query("SELECT COUNT(*) AS c FROM entries WHERE type = 'post' AND status = 'published'")
      .get() as { c: number };
    expect(postCount.c).toBe(4);

    const ftsCount = sqlite
      .query("SELECT COUNT(*) AS c FROM entries_fts WHERE entries_fts MATCH 'Cloudflare'")
      .get() as { c: number };
    expect(ftsCount.c).toBeGreaterThan(0);
  });

  test("allows safe content mutations and blocks sensitive/account mutations", async () => {
    const { request } = setupDemoTestServer();

    const loginRes = await request("/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "demo", password: "demo1234", mode: "token" }),
    });
    expect(loginRes.status).toBe(200);
    const loginJson = (await loginRes.json()) as AuthTokenResponse;
    const authHeaders = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${loginJson.accessToken}`,
    };

    const createPostRes = await request("/v1/admin/entries", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        slug: "visitor-test-post",
        type: "post",
        status: "published",
        translations: [
          {
            locale: "zh-CN",
            title: "Visitor Post",
            summary: "Test",
            contentMd: "Hello from demo visitor",
          },
        ],
      }),
    });
    expect(createPostRes.status).toBe(201);

    const safeSettingsRes = await request("/v1/admin/settings", {
      method: "PATCH",
      headers: authHeaders,
      body: JSON.stringify({ siteName: "Rin Demo Custom" }),
    });
    expect(safeSettingsRes.status).toBe(200);

    const blockedRoutes: Array<{ method: string; path: string; body?: unknown }> = [
      { method: "PATCH", path: "/v1/auth/profile", body: { displayName: "Hacked" } },
      {
        method: "POST",
        path: "/v1/users",
        body: { username: "evil", password: "password123", role: "admin" },
      },
      { method: "POST", path: "/v1/tokens", body: { name: "evil-pat", scopes: ["*"] } },
      { method: "PUT", path: "/v1/admin/plugins/repos", body: { plugins: ["foo/bar"] } },
      { method: "POST", path: "/v1/admin/import/markdown", body: { items: [] } },
      {
        method: "PATCH",
        path: "/v1/admin/settings",
        body: { webhook: { url: "https://evil.example/hook", secret: "12345" } },
      },
    ];

    for (const item of blockedRoutes) {
      const res = await request(item.path, {
        method: item.method,
        headers: authHeaders,
        body: item.body ? JSON.stringify(item.body) : undefined,
      });
      expect(res.status).toBe(403);
    }
  });

  test("resetDemoDatabase & handleScheduled wipe visitor changes and bump cacheEpoch", async () => {
    const { env, request, sqlite } = setupDemoTestServer();

    const loginRes = await request("/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "demo", password: "demo1234", mode: "token" }),
    });
    const { accessToken } = (await loginRes.json()) as AuthTokenResponse;

    await request("/v1/admin/entries", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({
        slug: "temporary-post",
        type: "post",
        status: "published",
        translations: [{ locale: "en", title: "Temp", summary: "Temp", contentMd: "Temp content" }],
      }),
    });

    const beforeEpoch = JSON.parse(
      (
        sqlite
          .query("SELECT value_json FROM site_settings WHERE key = 'cache.epoch' LIMIT 1")
          .get() as { value_json: string }
      ).value_json,
    ) as number;

    const resetRes = await resetDemoDatabase(env.DB, env);
    expect(resetRes.cacheEpoch).toBeGreaterThan(beforeEpoch);

    const tempRow = sqlite
      .query("SELECT id FROM entries WHERE slug = 'temporary-post' LIMIT 1")
      .get();
    expect(tempRow).toBeNull();

    await handleScheduled({} as ScheduledController, env, {} as ExecutionContext);

    const afterScheduledEpoch = JSON.parse(
      (
        sqlite
          .query("SELECT value_json FROM site_settings WHERE key = 'cache.epoch' LIMIT 1")
          .get() as { value_json: string }
      ).value_json,
    ) as number;
    expect(afterScheduledEpoch).toBeGreaterThan(resetRes.cacheEpoch);
  });
});
