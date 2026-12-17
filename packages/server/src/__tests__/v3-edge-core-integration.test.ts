import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { hashPassword } from "../crypto.ts";
import { createApiApp, type RinEnv } from "../index.ts";
import { invalidateCorsOriginsCache } from "../middleware/cors.ts";
import { createSqliteD1Mock } from "./d1-mock.ts";
import { TEST_BUILTIN_PLUGINS } from "./test-plugins.ts";

describe("v3 Edge Core Integration (demoted auth/entries/media + /v1/admin/resources)", () => {
  test("mounts auth, entries, media as equal plugins and serves friends declarative resource CRUD + actions", async () => {
    invalidateCorsOriginsCache();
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
      "0007_edge_static_engine.sql",
    ]) {
      sqlite.exec(
        readFileSync(
          resolve(import.meta.dir, `../../../../node_modules/@openrin/db/migrations/${file}`),
          "utf8",
        ),
      );
    }

    const now = new Date().toISOString();
    const pwHash = await hashPassword("admin123456");
    sqlite.run(
      "INSERT INTO users (username, display_name, email, password_hash, role, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'admin', 'active', ?, ?)",
      ["admin", "Admin", "admin@example.com", pwHash, now, now],
    );

    const db = createSqliteD1Mock(sqlite);
    const env: RinEnv = {
      DB: db,
      JWT_SECRET: "test-secret",
    };

    const app = createApiApp({ plugins: TEST_BUILTIN_PLUGINS });
    const loginRes = await app.request(
      "/v1/auth/login",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username: "admin", password: "admin123456", mode: "token" }),
      },
      env,
    );
    expect(loginRes.status).toBe(200);
    const { accessToken } = (await loginRes.json()) as { accessToken: string };
    const authHeaders = {
      authorization: `Bearer ${accessToken}`,
      "content-type": "application/json",
    };

    // 1. Runtime lists demoted foundation plugins (auth, entries, media) alongside feature plugins
    const runtimeRes = await app.request(
      "/v1/admin/plugins/runtime",
      { headers: authHeaders },
      env,
    );
    expect(runtimeRes.status).toBe(200);
    const runtimeJson = (await runtimeRes.json()) as {
      plugins: Array<{ id: string; state: string; locked: boolean }>;
    };
    const ids = new Map(runtimeJson.plugins.map((p) => [p.id, p]));
    expect(ids.get("auth")?.state).toBe("active");
    expect(ids.get("entries")?.state).toBe("active");
    expect(ids.get("media")?.state).toBe("active");

    // 2. Declarative resource manifest includes friends:links
    const manRes = await app.request("/v1/admin/resources/manifest", { headers: authHeaders }, env);
    expect(manRes.status).toBe(200);
    const manJson = (await manRes.json()) as {
      resources: Array<{ pluginId: string; id: string }>;
    };
    expect(manJson.resources.some((r) => r.pluginId === "friends" && r.id === "links")).toBe(true);

    // 3. Create + list + batch approve via /v1/admin/resources/friends/links
    const createRes = await app.request(
      "/v1/admin/resources/friends/links",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          name: "Rin Docs",
          description: "Official docs",
          avatar_url: "https://example.com/a.png",
          site_url: "https://docs.example.com",
          status: "pending",
          sort_order: 1,
        }),
      },
      env,
    );
    expect(createRes.status).toBe(201);
    const { item } = (await createRes.json()) as { item: { id: number; status: string } };
    expect(item.status).toBe("pending");

    const approveRes = await app.request(
      "/v1/admin/resources/friends/links/actions/approve",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ ids: [String(item.id)] }),
      },
      env,
    );
    expect(approveRes.status).toBe(200);

    const listRes = await app.request(
      "/v1/admin/resources/friends/links?filter[status]=approved",
      { headers: authHeaders },
      env,
    );
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as { total: number; items: Array<{ id: number }> };
    expect(listJson.total).toBe(1);
    expect(listJson.items[0]?.id).toBe(item.id);
  });
});
