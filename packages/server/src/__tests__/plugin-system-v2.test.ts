import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { PluginPurgeResultDTO } from "@openrin/contracts";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import { hashPassword } from "../crypto.ts";
import { createApiApp, type RegisteredServerPluginEntry, type RinEnv, Router } from "../index.ts";
import { invalidateCorsOriginsCache } from "../middleware/cors.ts";
import { handleQueue } from "../runtime.ts";
import { createSqliteD1Mock } from "./d1-mock.ts";
import { createMockTaskQueue, TEST_BUILTIN_PLUGINS } from "./test-plugins.ts";

async function createV2TestServer(communityPlugins: readonly RegisteredServerPluginEntry[] = []) {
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

  const rawD1 = createSqliteD1Mock(sqlite);
  let prepareCount = 0;
  const countedD1 = new Proxy(rawD1, {
    get(target, prop, receiver) {
      if (prop === "prepare") {
        return (q: string) => {
          prepareCount++;
          return target.prepare(q);
        };
      }
      return Reflect.get(target, prop, receiver);
    },
  });

  const mockQueue = createMockTaskQueue();
  const env: RinEnv = {
    DB: countedD1,
    JWT_SECRET: "v2-test-secret",
    TASK_QUEUE: mockQueue.binding,
  };
  const app = createApiApp({ plugins: TEST_BUILTIN_PLUGINS, communityPlugins });

  const loginRes = await app.fetch(
    new Request("http://localhost/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "admin123456", mode: "token" }),
    }),
    env,
  );
  const { accessToken } = (await loginRes.json()) as { accessToken: string };
  const authHeaders = {
    Authorization: `Bearer ${accessToken}`,
    "Content-Type": "application/json",
  };

  return {
    sqlite,
    env,
    app,
    authHeaders,
    getPrepareCount: () => prepareCount,
    resetPrepareCount: () => {
      prepareCount = 0;
    },
  };
}

describe("Plugin System v2 — Cordis-style Kernel, MCP Plugin, Equal Purge & Perf", () => {
  test("MCP plugin supports disable/re-enable reactive tool registration and registerApiTool", async () => {
    const guestbookPlugin: RegisteredServerPluginEntry = {
      id: "guestbook",
      defaultEnabled: true,
      manifest: {
        id: "guestbook",
        name: "Guestbook",
        description: "Guestbook",
        defaultEnabled: true,
        slots: [],
        community: true,
      },
      load: () =>
        defineServerPlugin({
          id: "guestbook",
          inject: { required: ["router"], optional: ["mcp"] },
          apply(ctx) {
            const sub = new Router();
            sub.get("/hello", (c) => c.json({ hello: "world" }));
            ctx.onDispose(ctx.require("router").route("/v1/plugins/guestbook", sub));

            ctx.inject(["mcp"], (mcpCtx) => {
              mcpCtx.onDispose(
                mcpCtx.require("mcp").registerApiTool({
                  name: "guestbook_hello",
                  description: "Call guestbook hello API",
                  inputSchema: { type: "object", properties: {} },
                  method: "GET",
                  path: "/v1/plugins/guestbook/hello",
                }),
              );
            });
          },
        }),
    };

    const { app, env, authHeaders } = await createV2TestServer([guestbookPlugin]);

    const mcpCall = (method: string, params: Record<string, unknown> = {}) =>
      app.fetch(
        new Request("http://localhost/mcp", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        }),
        env,
      );

    // 1. Both core, built-in plugin (comments), and community plugin (guestbook) tools are listed
    const list1 = await mcpCall("tools/list");
    expect(list1.status).toBe(200);
    const json1 = (await list1.json()) as { result: { tools: Array<{ name: string }> } };
    const names1 = json1.result.tools.map((t) => t.name);
    expect(names1).toContain("list_entries");
    expect(names1).toContain("list_comments");
    expect(names1).toContain("guestbook_hello");

    // Execute registerApiTool -> invokes /v1/plugins/guestbook/hello internally
    const callRes = await mcpCall("tools/call", { name: "guestbook_hello", arguments: {} });
    expect(callRes.status).toBe(200);
    const callJson = (await callRes.json()) as {
      result: { content: Array<{ text: string }> };
    };
    expect(JSON.parse(callJson.result.content[0]!.text)).toEqual({ hello: "world" });

    // 2. Disable comments -> only comment tools disappear from tools/list
    await app.fetch(
      new Request("http://localhost/v1/admin/modules", {
        method: "PATCH",
        headers: authHeaders,
        body: JSON.stringify({ modules: { comments: false } }),
      }),
      env,
    );
    const list2 = (await (await mcpCall("tools/list")).json()) as {
      result: { tools: Array<{ name: string }> };
    };
    expect(list2.result.tools.some((t) => t.name === "list_comments")).toBe(false);
    expect(list2.result.tools.some((t) => t.name === "guestbook_hello")).toBe(true);

    // 3. Disable mcp -> /mcp returns 404, while guestbook HTTP API stays 200!
    await app.fetch(
      new Request("http://localhost/v1/admin/modules", {
        method: "PATCH",
        headers: authHeaders,
        body: JSON.stringify({ modules: { mcp: false } }),
      }),
      env,
    );
    expect((await mcpCall("tools/list")).status).toBe(404);
    expect(
      (await app.fetch(new Request("http://localhost/v1/plugins/guestbook/hello"), env)).status,
    ).toBe(200);

    // 4. Re-enable mcp & comments -> child inject fibers wake up reactively
    await app.fetch(
      new Request("http://localhost/v1/admin/modules", {
        method: "PATCH",
        headers: authHeaders,
        body: JSON.stringify({ modules: { mcp: true, comments: true } }),
      }),
      env,
    );
    const list4 = (await (await mcpCall("tools/list")).json()) as {
      result: { tools: Array<{ name: string }> };
    };
    expect(list4.result.tools.some((t) => t.name === "list_comments")).toBe(true);
    expect(list4.result.tools.some((t) => t.name === "guestbook_hello")).toBe(true);
  });

  test("Equal Purge & Re-enable works for built-in tags plugin without breaking entries", async () => {
    const { app, env, authHeaders, sqlite } = await createV2TestServer();

    // Create an entry with tags
    const createRes = await app.fetch(
      new Request("http://localhost/v1/admin/entries", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          slug: "tagged-post",
          type: "post",
          status: "published",
          tagSlugs: ["workers", "cordis"],
          translations: [{ locale: "en", title: "Tagged", summary: "Sum", contentMd: "Body" }],
        }),
      }),
      env,
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { id: number };

    // Disable tags
    await app.fetch(
      new Request("http://localhost/v1/admin/modules", {
        method: "PATCH",
        headers: authHeaders,
        body: JSON.stringify({ modules: { tags: false } }),
      }),
      env,
    );

    // Purge tags data -> drops tags & entry_tags tables!
    const purgeRes = await app.fetch(
      new Request("http://localhost/v1/admin/plugins/tags/data", {
        method: "DELETE",
        headers: authHeaders,
      }),
      env,
    );
    expect(purgeRes.status).toBe(200);
    const purged = (await purgeRes.json()) as PluginPurgeResultDTO;
    expect(purged.droppedTables).toContain("tags");
    expect(purged.droppedTables).toContain("entry_tags");

    // Verify tables are actually dropped
    const tblCheck = sqlite
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('tags', 'entry_tags')",
      )
      .all();
    expect(tblCheck).toHaveLength(0);

    // Core entry APIs MUST still work with tagSlugs: [] and 0 errors
    const entryDetailRes = await app.fetch(
      new Request(`http://localhost/v1/admin/entries/${created.id}`, { headers: authHeaders }),
      env,
    );
    expect(entryDetailRes.status).toBe(200);
    expect(((await entryDetailRes.json()) as { tagSlugs: string[] }).tagSlugs).toEqual([]);

    const publicEntryRes = await app.fetch(
      new Request("http://localhost/v1/entries/tagged-post"),
      env,
    );
    expect(publicEntryRes.status).toBe(200);

    // Re-enable tags -> auto-runs migrations and recreates tables cleanly!
    const reenableRes = await app.fetch(
      new Request("http://localhost/v1/admin/modules", {
        method: "PATCH",
        headers: authHeaders,
        body: JSON.stringify({ modules: { tags: true } }),
      }),
      env,
    );
    expect(reenableRes.status).toBe(200);
    const tblRecreated = sqlite
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('tags', 'entry_tags')",
      )
      .all();
    expect(tblRecreated).toHaveLength(2);
  });

  test("Orphaned plugin data detection and cleanup + Queue dead-task ack()", async () => {
    const { app, env, authHeaders, sqlite } = await createV2TestServer();

    // Simulate orphaned community plugin data left behind after removing plugin from RIN_PLUGINS
    sqlite.exec("CREATE TABLE plugin_old_mod_notes (id INTEGER PRIMARY KEY, body TEXT)");
    sqlite.exec("INSERT INTO plugin_old_mod_notes (id, body) VALUES (1, 'orphan')");
    sqlite
      .prepare(
        "INSERT INTO plugin_tables (plugin_id, table_name) VALUES ('old-mod', 'plugin_old_mod_notes')",
      )
      .run();
    sqlite
      .prepare(
        "INSERT INTO plugin_kv (plugin_id, key, value_json) VALUES ('old-mod', 'cursor', '42')",
      )
      .run();

    const runtimeRes = await app.fetch(
      new Request("http://localhost/v1/admin/plugins/runtime", { headers: authHeaders }),
      env,
    );
    expect(runtimeRes.status).toBe(200);
    const runtimeJson = (await runtimeRes.json()) as {
      orphans: Array<{ pluginId: string; tables: string[]; kvCount: number }>;
    };
    const orphan = runtimeJson.orphans.find((o) => o.pluginId === "old-mod");
    expect(orphan).toBeDefined();
    expect(orphan?.tables).toContain("plugin_old_mod_notes");
    expect(orphan?.kvCount).toBe(1);

    const purgeOrphan = await app.fetch(
      new Request("http://localhost/v1/admin/plugins/old-mod/data", {
        method: "DELETE",
        headers: authHeaders,
      }),
      env,
    );
    expect(purgeOrphan.status).toBe(200);
    const purgeResult = (await purgeOrphan.json()) as PluginPurgeResultDTO;
    expect(purgeResult.droppedTables).toContain("plugin_old_mod_notes");
    expect(purgeResult.deletedKvRows).toBe(1);

    // Dead queue task for disabled/unregistered plugin must ack() instead of retry()
    let acked = 0;
    let retried = 0;
    await handleQueue(
      {
        queue: "test",
        messages: [
          {
            id: "m1",
            timestamp: new Date(),
            body: { type: "non-existent-plugin:job", data: {} },
            attempts: 1,
            ack: () => {
              acked++;
            },
            retry: () => {
              retried++;
            },
          },
        ],
        ackAll: () => {},
        retryAll: () => {},
      } as unknown as MessageBatch<unknown>,
      env,
      {} as ExecutionContext,
    );
    expect(acked).toBe(1);
    expect(retried).toBe(0);
  });

  test("Warm requests perform 0 extra D1 plugin reconcile queries", async () => {
    const { app, env, resetPrepareCount, getPrepareCount } = await createV2TestServer();
    // Warm up
    await app.fetch(new Request("http://localhost/v1/health"), env);
    resetPrepareCount();
    await app.fetch(new Request("http://localhost/v1/health"), env);
    expect(getPrepareCount()).toBeLessThanOrEqual(1);
  });

  test("GET /v1/admin/plugins/runtime includes bundled theme plugins with active state", async () => {
    const { sqlite, env } = await createV2TestServer();
    const now = new Date().toISOString();
    sqlite
      .prepare(
        "INSERT OR REPLACE INTO site_settings (key, value_json, is_public, updated_at) VALUES ('theme.active', ?, 1, ?)",
      )
      .run(JSON.stringify("shiue"), now);

    const app = createApiApp({
      plugins: TEST_BUILTIN_PLUGINS,
      themes: [
        {
          id: "classic",
          name: "Rin Classic",
          version: "1.0.0",
          description: "Default built-in theme",
          settingsSchema: [],
        },
        {
          id: "shiue",
          name: "Shiue",
          version: "1.2.0",
          description: "Masonry community theme",
          settingsSchema: [],
        },
      ],
    });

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
    const runtimeJson = (await runtimeRes.json()) as {
      plugins: Array<{
        id: string;
        kind?: string;
        enabled: boolean;
        state: string;
        community: boolean;
        locked: boolean;
      }>;
    };

    const classic = runtimeJson.plugins.find((p) => p.id === "classic");
    const shiue = runtimeJson.plugins.find((p) => p.id === "shiue");
    expect(classic).toMatchObject({
      id: "classic",
      kind: "theme",
      enabled: false,
      state: "disabled",
      community: false,
      locked: true,
    });
    expect(shiue).toMatchObject({
      id: "shiue",
      kind: "theme",
      enabled: true,
      state: "active",
      community: true,
      locked: false,
    });
  });
});
