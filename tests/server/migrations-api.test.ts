import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import type { ApplyMigrationsResponseDTO, MigrationStatusDTO } from "@openrin/contracts";
import { createApiApp, type RinEnv } from "@openrin/server";
import { ENTRIES_MIGRATIONS } from "../../plugins/entries/src/migrations.ts";
import { createSqliteD1Mock } from "./d1-mock.ts";
import { TEST_BUILTIN_PLUGINS } from "./test-plugins.ts";

describe("@openrin/server setup & admin migrations API", () => {
  test("POST /v1/setup auto-migrates a completely empty D1 DB and admin migration endpoints work", async () => {
    const sqlite = new Database(":memory:");
    const env: RinEnv = {
      DB: createSqliteD1Mock(sqlite),
    };
    const api = createApiApp({
      plugins: TEST_BUILTIN_PLUGINS.map((p) =>
        p.id === "entries" ? { ...p, migrations: ENTRIES_MIGRATIONS } : p,
      ),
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
      api.fetch(new Request(`https://rin.example${path}`, init), env);

    // 1. Setup on a fresh empty DB (zero tables) succeeds with 201 and sets session cookie
    const setupRes = await request("/v1/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "admin",
        password: "password123",
        displayName: "Admin",
        siteName: "Rin Test",
        siteDescription: "Zero-table setup",
        defaultLocale: "zh-CN",
        mode: "cookie",
      }),
    });
    expect(setupRes.status).toBe(201);
    const cookie = setupRes.headers.get("set-cookie")?.split(";")[0] ?? "";
    expect(cookie).toContain("rin_session=");

    // 2. Unauthenticated GET /v1/admin/migrations -> 401
    const unauthRes = await request("/v1/admin/migrations");
    expect(unauthRes.status).toBe(401);

    // 3. Authenticated GET /v1/admin/migrations -> 0 pending
    const statusRes = await request("/v1/admin/migrations", {
      headers: { Cookie: cookie },
    });
    expect(statusRes.status).toBe(200);
    const status = (await statusRes.json()) as MigrationStatusDTO;
    expect(status.pending).toEqual([]);
    expect(status.applied.length).toBe(status.total);
    expect(status.total).toBeGreaterThanOrEqual(6);

    // 4. Simulate a pending migration by removing one applied migration from d1_migrations
    const targetMig = status.applied[status.applied.length - 1]!;
    sqlite.query("DELETE FROM d1_migrations WHERE name = ?").run(targetMig);
    const pendingRes = await request("/v1/admin/migrations", {
      headers: { Cookie: cookie },
    });
    const pendingStatus = (await pendingRes.json()) as MigrationStatusDTO;
    expect(pendingStatus.pending).toEqual([targetMig]);

    // 5. POST /v1/admin/migrations/apply applies it and returns pending: []
    const applyRes = await request("/v1/admin/migrations/apply", {
      method: "POST",
      headers: { Cookie: cookie },
    });
    expect(applyRes.status).toBe(200);
    const applyBody = (await applyRes.json()) as ApplyMigrationsResponseDTO;
    expect(applyBody.applied).toEqual([targetMig]);
    expect(applyBody.pending).toEqual([]);
  });
});
