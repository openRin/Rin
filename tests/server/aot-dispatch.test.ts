import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  createApiApp,
  getHostForApp,
  type RegisteredServerPluginEntry,
  type RinEnv,
  Router,
} from "@openrin/server";
import { hashPassword } from "@openrin/server/crypto";
import { API_AOT_DISPATCH } from "../../.rin/generated/api-dispatch.ts";
import { createSqliteD1Mock } from "./d1-mock.ts";
import { TEST_BUILTIN_PLUGINS } from "./test-plugins.ts";

async function setupAotApp() {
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
    "0008_perf_indexes.sql",
    "0012_entry_pinned_at.sql",
  ]) {
    sqlite.exec(readFileSync(resolve(import.meta.dir, `../../migrations/${file}`), "utf8"));
  }
  for (const plugin of TEST_BUILTIN_PLUGINS) {
    for (const mig of plugin.migrations ?? []) {
      sqlite.exec(mig.sql);
    }
  }

  const now = new Date().toISOString();
  const pwHash = await hashPassword("admin123456");
  sqlite
    .prepare(
      "INSERT INTO users (id, username, display_name, password_hash, role, status, created_at, updated_at) VALUES (1, 'admin', 'Admin', ?, 'admin', 'active', ?, ?)",
    )
    .run(pwHash, now, now);
  sqlite
    .prepare(
      "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES ('site.initialized', 'true', 1, ?), ('cache.epoch', '1', 1, ?)",
    )
    .run(now, now);

  const env: RinEnv = { DB: createSqliteD1Mock(sqlite), JWT_SECRET: "aot-test-secret" };
  const app = createApiApp({
    plugins: TEST_BUILTIN_PLUGINS,
    aotDispatch: API_AOT_DISPATCH,
  });
  const host = getHostForApp(app)!;
  return { sqlite, env, app, host };
}

describe("AOT Compile-Time Dispatch & On-Demand Plugin Activation", () => {
  test("GET /v1/comments activates comments and turnstile plugins", async () => {
    const { app, env, host } = await setupAotApp();
    const res = await app.fetch(new Request("http://localhost/v1/comments?entryId=1"), env);
    expect(res.status).toBe(200);
    const active = host.kernel.listFibers().map((f) => f.id);
    expect(active).toEqual(["comments", "turnstile"]);
  });

  test("GET /v1/entries activates only tags via event hook", async () => {
    const { app, env, host } = await setupAotApp();
    const res = await app.fetch(new Request("http://localhost/v1/entries"), env);
    expect(res.status).toBe(200);
    const active = host.kernel.listFibers().map((f) => f.id);
    expect(active).toEqual(["entries", "media", "tags"]);
  });

  test("POST /mcp activates mcp + MCP tool plugins, and disabling comments removes its tools", async () => {
    const { app, env, host } = await setupAotApp();

    // First login via auth
    const loginRes = await app.fetch(
      new Request("http://localhost/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "admin", password: "admin123456", mode: "token" }),
      }),
      env,
    );
    expect(loginRes.status).toBe(200);
    const { accessToken } = (await loginRes.json()) as { accessToken: string };
    const authHeaders = {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    };

    // Only auth (+ its OAuth provider plugin) should be mounted so far
    expect(host.kernel.listFibers().map((f) => f.id)).toEqual(["auth", "oauth-oidc"]);

    const list1 = await app.fetch(
      new Request("http://localhost/mcp", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      }),
      env,
    );
    expect(list1.status).toBe(200);
    const json1 = (await list1.json()) as { result: { tools: Array<{ name: string }> } };
    expect(json1.result.tools.map((t) => t.name)).toContain("list_comments");
    expect(json1.result.tools.map((t) => t.name)).toContain("list_entries");
    expect(host.kernel.getFiber("tags")).toBeUndefined();
    expect(host.kernel.getFiber("importer")).toBeUndefined();

    // Disable comments -> reconciles and disposes comments
    const disableRes = await app.fetch(
      new Request("http://localhost/v1/admin/modules", {
        method: "PATCH",
        headers: authHeaders,
        body: JSON.stringify({ modules: { comments: false } }),
      }),
      env,
    );
    expect(disableRes.status).toBe(200);

    const list2 = await app.fetch(
      new Request("http://localhost/mcp", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
      }),
      env,
    );
    expect(list2.status).toBe(200);
    const json2 = (await list2.json()) as { result: { tools: Array<{ name: string }> } };
    expect(json2.result.tools.map((t) => t.name)).not.toContain("list_comments");
  });

  test("GET /v1/admin/plugins/runtime reconciles all enabled plugins", async () => {
    const { app, env, host } = await setupAotApp();
    const loginRes = await app.fetch(
      new Request("http://localhost/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "admin", password: "admin123456", mode: "token" }),
      }),
      env,
    );
    const { accessToken } = (await loginRes.json()) as { accessToken: string };
    const runtimeRes = await app.fetch(
      new Request("http://localhost/v1/admin/plugins/runtime", {
        headers: { Authorization: `Bearer ${accessToken}` },
      }),
      env,
    );
    expect(runtimeRes.status).toBe(200);
    expect(host.kernel.getFiber("comments")?.state).toBe("active");
    expect(host.kernel.getFiber("entries")?.state).toBe("active");
  });

  test("community plugin without serverCapabilities works on cold isolate (routes, global middleware, cron, events)", async () => {
    const { env } = await setupAotApp();
    let cronRan = 0;

    const demoPluginEntry: RegisteredServerPluginEntry = {
      id: "demo-mode",
      defaultEnabled: true,
      locked: true,
      manifest: {
        id: "demo-mode",
        name: "Demo Mode",
        description: "Demo sandbox",
        version: "2.0.0",
        defaultEnabled: true,
        slots: [],
        community: true,
        locked: true,
      },
      load: () => ({
        id: "demo-mode",
        name: "Demo Mode",
        description: "Demo sandbox",
        version: "2.0.0",
        defaultEnabled: true,
        inject: ["router", "cron"],
        apply(ctx) {
          const router = ctx.require("router");
          const cron = ctx.require("cron");
          const sub = new Router();
          sub.get("/info", (c) => c.json({ enabled: true }));
          sub.post("/seed", (c) => c.json({ seeded: true }, 201));
          ctx.onDispose(router.route("/v1/plugins/demo-mode", sub));
          ctx.onDispose(
            router.use("*", async (c, next) => {
              if (c.req.method === "POST" && new URL(c.req.url).pathname === "/v1/users") {
                return c.json({ error: { code: "FORBIDDEN" } }, 403);
              }
              await next();
            }),
          );
          ctx.onDispose(
            cron.register("demo-mode:reset", async () => {
              cronRan += 1;
            }),
          );
        },
      }),
    };

    const demoApp = createApiApp({
      plugins: [...TEST_BUILTIN_PLUGINS, demoPluginEntry],
      lockedModuleIds: ["demo-mode"],
      aotDispatch: {
        ...API_AOT_DISPATCH,
        resolveRoutePluginIds: (path) => [
          ...API_AOT_DISPATCH.resolveRoutePluginIds(path),
          "demo-mode",
        ],
        cronPluginIds: [...API_AOT_DISPATCH.cronPluginIds, "demo-mode"],
        alwaysActivePluginIds: ["demo-mode"],
      },
    });
    const demoHost = getHostForApp(demoApp)!;

    // 1. Cold POST /seed and GET /info succeed without full reconcile()
    const seedRes = await demoApp.fetch(
      new Request("http://localhost/v1/plugins/demo-mode/seed", { method: "POST" }),
      env,
    );
    expect(seedRes.status).toBe(201);
    expect(await seedRes.json()).toEqual({ seeded: true });

    const infoRes = await demoApp.fetch(
      new Request("http://localhost/v1/plugins/demo-mode/info"),
      env,
    );
    expect(infoRes.status).toBe(200);
    expect(await infoRes.json()).toEqual({ enabled: true });

    // 2. Cold global middleware guardrail blocks POST /v1/users
    const blockedRes = await demoApp.fetch(
      new Request("http://localhost/v1/users", { method: "POST" }),
      env,
    );
    expect(blockedRes.status).toBe(403);

    // 3. Cron reconciles and runs demo-mode:reset
    await demoHost.reconcileForCron(env, env.DB);
    await demoHost.runCronAll({
      db: env.DB as never,
      env: env as unknown as Record<string, unknown>,
      controller: {} as ScheduledController,
      execCtx: {} as ExecutionContext,
    });
    expect(cronRan).toBe(1);

    // 4. Emitting an event on a fresh host reconciles alwaysActivePluginIds
    const eventApp = createApiApp({
      plugins: [...TEST_BUILTIN_PLUGINS, demoPluginEntry],
      lockedModuleIds: ["demo-mode"],
      aotDispatch: {
        ...API_AOT_DISPATCH,
        resolveRoutePluginIds: (path) => [
          ...API_AOT_DISPATCH.resolveRoutePluginIds(path),
          "demo-mode",
        ],
        cronPluginIds: [...API_AOT_DISPATCH.cronPluginIds, "demo-mode"],
        alwaysActivePluginIds: ["demo-mode"],
      },
    });
    const eventHost = getHostForApp(eventApp)!;
    eventHost.state.db = env.DB;
    eventHost.state.env = env;
    await eventHost.kernel.events.parallel("custom:test-event" as never, {});
    expect(eventHost.kernel.getFiber("demo-mode")?.state).toBe("active");
  });

  test("admin entries list & detail merge tags hydration into a single D1 batch and cache cookie auth", async () => {
    const { sqlite, app, env } = await setupAotApp();
    const now = new Date().toISOString();
    sqlite
      .prepare(
        "INSERT INTO entries (id, slug, type, status, author_id, pinned, listed, published_at, created_at, updated_at) VALUES (1, 'hello-world', 'post', 'published', 1, 0, 1, ?, ?, ?)",
      )
      .run(now, now, now);
    sqlite
      .prepare(
        "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, render_version, render_mode, plain_text, updated_at) VALUES (1, 'en', 'Hello', 'Summary', '# Hi', '<p>Hi</p>', 3, 'edge-fallback', 'Hi', ?)",
      )
      .run(now);
    sqlite
      .prepare(
        "INSERT INTO tags (id, slug, name, created_at) VALUES (1, 'cf-workers', 'CF Workers', ?)",
      )
      .run(now);
    sqlite
      .prepare("INSERT INTO entry_tags (entry_id, tag_id, created_at) VALUES (1, 1, ?)")
      .run(now);

    // Cookie login
    const loginRes = await app.fetch(
      new Request("http://localhost/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "admin", password: "admin123456", mode: "cookie" }),
      }),
      env,
    );
    expect(loginRes.status).toBe(200);
    const setCookie = loginRes.headers.get("Set-Cookie") ?? "";
    const cookiePair = setCookie.split(";")[0]!;
    expect(cookiePair).toContain("rin_session=");

    // 1st unpaginated list request: warms snapshot + cookie cache; tags hydrated in BATCH 3
    const r1 = await app.fetch(
      new Request("http://localhost/v1/admin/entries", { headers: { Cookie: cookiePair } }),
      env,
    );
    expect(r1.status).toBe(200);
    const j1 = (await r1.json()) as { items: Array<{ id: number; tagSlugs: string[] }> };
    expect(j1.items[0]?.tagSlugs).toEqual(["cf-workers"]);
    const st1 = r1.headers.get("Server-Timing") ?? "";
    expect(st1).toContain("BATCH 3");

    // 2nd unpaginated list request: hits cookie-cache -> 0 auth RTTs, 1 total RTT!
    const r2 = await app.fetch(
      new Request("http://localhost/v1/admin/entries", { headers: { Cookie: cookiePair } }),
      env,
    );
    expect(r2.status).toBe(200);
    const st2 = r2.headers.get("Server-Timing") ?? "";
    expect(st2).toContain("auth;dur=");
    expect(st2).toContain('desc="cookie-cache"');
    expect(st2).toContain('desc="1 RTT"');

    // Detail request: hits cookie-cache + BATCH 3 -> 1 total RTT with tagSlugs!
    const r3 = await app.fetch(
      new Request("http://localhost/v1/admin/entries/1", { headers: { Cookie: cookiePair } }),
      env,
    );
    expect(r3.status).toBe(200);
    const j3 = (await r3.json()) as { id: number; tagSlugs: string[] };
    expect(j3.tagSlugs).toEqual(["cf-workers"]);
    const st3 = r3.headers.get("Server-Timing") ?? "";
    expect(st3).toContain("BATCH 3");
    expect(st3).toContain('desc="1 RTT"');

    // Logout immediately invalidates cookie cache
    const logoutRes = await app.fetch(
      new Request("http://localhost/v1/auth/logout", {
        method: "POST",
        headers: { Cookie: cookiePair },
      }),
      env,
    );
    expect(logoutRes.status).toBe(200);

    const r4 = await app.fetch(
      new Request("http://localhost/v1/admin/entries", { headers: { Cookie: cookiePair } }),
      env,
    );
    expect(r4.status).toBe(401);
  });
});
