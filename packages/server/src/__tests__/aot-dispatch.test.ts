import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { API_AOT_DISPATCH } from "../../../../apps/web/src/generated/api-dispatch.ts";
import { hashPassword } from "../crypto.ts";
import { createApiApp, getHostForApp, type RegisteredServerPluginEntry, type RinEnv, Router } from "../index.ts";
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
  ]) {
    sqlite.exec(readFileSync(resolve(import.meta.dir, `../../../db/migrations/${file}`), "utf8"));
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
  test("GET /v1/comments activates only comments plugin", async () => {
    const { app, env, host } = await setupAotApp();
    const res = await app.fetch(new Request("http://localhost/v1/comments?entryId=1"), env);
    expect(res.status).toBe(200);
    const active = host.kernel.listFibers().map((f) => f.id);
    expect(active).toEqual(["comments"]);
  });

  test("GET /v1/entries activates only tags via event hook", async () => {
    const { app, env, host } = await setupAotApp();
    const res = await app.fetch(new Request("http://localhost/v1/entries"), env);
    expect(res.status).toBe(200);
    const active = host.kernel.listFibers().map((f) => f.id);
    expect(active).toEqual(["tags"]);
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

    // Only auth should be mounted so far
    expect(host.kernel.listFibers().map((f) => f.id)).toEqual(["auth"]);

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
    expect(host.kernel.getFiber("entries")).toBeUndefined();
    expect(host.kernel.getFiber("media")).toBeUndefined();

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
        resolveRoutePluginIds: (path) => [...API_AOT_DISPATCH.resolveRoutePluginIds(path), "demo-mode"],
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
        resolveRoutePluginIds: (path) => [...API_AOT_DISPATCH.resolveRoutePluginIds(path), "demo-mode"],
        cronPluginIds: [...API_AOT_DISPATCH.cronPluginIds, "demo-mode"],
        alwaysActivePluginIds: ["demo-mode"],
      },
    });
    const eventHost = getHostForApp(eventApp)!;
    eventHost.state.db = env.DB;
    eventHost.state.env = env;
    await eventHost.kernel.events.emit("custom:test-event", {});
    expect(eventHost.kernel.getFiber("demo-mode")?.state).toBe("active");
  });
});
