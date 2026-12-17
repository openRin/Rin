import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { AuthTokenResponse } from "@openrin/contracts";
import {
  type AotPluginDispatch,
  createApiApp,
  normalizePrimaryD1Env,
  type RegisteredServerPluginEntry,
  type RinEnv,
  resolveAllD1Bindings,
} from "@openrin/server";
import { RinPluginManifestSchema } from "../../../../packages/contracts/src/plugins.ts";
import { parse } from "../../../../packages/contracts/src/validate.ts";
import { createSqliteD1Mock } from "../../../../packages/server/src/__tests__/d1-mock.ts";
import {
  createMockTaskQueue,
  TEST_BUILTIN_PLUGINS,
} from "../../../../packages/server/src/__tests__/test-plugins.ts";
import { getIsolateCache } from "../../../../packages/server/src/isolate-cache.ts";
import { handleHealthRequest } from "../../../../packages/server/src/routes/health.ts";
import { generateApiDispatchSource } from "../../../../scripts/lib/aot-dispatch-codegen.ts";
import dbMigratorServerPlugin from "../server.ts";
import { DB_MIGRATOR_JOB_KEY, type DbMigratorStatusResponse } from "../types.ts";

const TEST_PLUGINS_WITH_MIGRATOR: readonly RegisteredServerPluginEntry[] = [
  ...TEST_BUILTIN_PLUGINS,
  {
    id: dbMigratorServerPlugin.id,
    defaultEnabled: true,
    manifest: {
      id: dbMigratorServerPlugin.id,
      name: dbMigratorServerPlugin.name ?? dbMigratorServerPlugin.id,
      description: dbMigratorServerPlugin.description ?? "",
      defaultEnabled: true,
      slots: ["admin:sidebar"],
      community: true,
    },
    load: () => dbMigratorServerPlugin,
  },
];

async function drainMigratorQueue(
  queue: ReturnType<typeof createMockTaskQueue>,
  env: RinEnv,
): Promise<void> {
  const { handleQueue } = await import("../../../../packages/server/src/runtime.ts");
  while (queue.messages.length > 0) {
    const batch = queue.messages.splice(0, queue.messages.length);
    await handleQueue(
      { messages: batch } as unknown as MessageBatch<unknown>,
      env,
      {} as ExecutionContext,
      TEST_PLUGINS_WITH_MIGRATOR,
    );
  }
}

function createMigratedSqlite(): Database {
  const sqlite = new Database(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  for (const file of [
    "0000_init.sql",
    "0001_moment_translations.sql",
    "0002_entry_translation_order.sql",
    "0005_media_variants.sql",
  ]) {
    sqlite.exec(
      readFileSync(resolve(import.meta.dir, `../../../../packages/db/migrations/${file}`), "utf8"),
    );
  }
  return sqlite;
}

async function setupMigratorTest(options?: { withTarget?: boolean; prefillTarget?: boolean }) {
  const sourceSqlite = createMigratedSqlite();
  const targetSqlite = options?.withTarget === false ? null : new Database(":memory:");
  if (targetSqlite && options?.prefillTarget) {
    targetSqlite.exec("CREATE TABLE legacy_tbl (id INTEGER PRIMARY KEY, val TEXT);");
    targetSqlite.prepare("INSERT INTO legacy_tbl (id, val) VALUES (1, 'old')").run();
  }

  const queue = createMockTaskQueue();
  const env: RinEnv = {
    DB: createSqliteD1Mock(sourceSqlite),
    ...(targetSqlite ? { DB_TARGET: createSqliteD1Mock(targetSqlite) } : {}),
    TASK_QUEUE: queue.binding,
  };

  const api = createApiApp({ plugins: TEST_PLUGINS_WITH_MIGRATOR });
  const req = async (path: string, init?: RequestInit) => {
    const res = await api.fetch(new Request(`https://rin.example${path}`, init), env);
    if (queue.messages.length > 0 && !path.startsWith("/v1/admin/db-migrator")) {
      await drainMigratorQueue(queue, env);
    }
    return res;
  };

  const setupRes = await req("/v1/setup", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      siteName: "Rin Migrator Test",
      defaultLocale: "zh-CN",
      username: "admin",
      password: "password123",
      mode: "token",
    }),
  });
  expect(setupRes.status).toBe(201);
  const { accessToken } = (await setupRes.json()) as AuthTokenResponse;
  const authHeaders = {
    Authorization: `Bearer ${accessToken}`,
    "Content-Type": "application/json",
  };

  // db-migrator is enabled by default when opted in via RIN_PLUGINS
  const statusCheck = await req("/v1/admin/db-migrator/status", { headers: authHeaders });
  expect(statusCheck.status).toBe(200);

  return { sourceSqlite, targetSqlite, queue, env, api, req, authHeaders };
}

describe("db-migrator plugin", () => {
  test("resolveAllD1Bindings detects primary and secondary D1 bindings while ignoring other CF bindings", () => {
    const d1Main = createSqliteD1Mock(new Database(":memory:"));
    const d1Apac = createSqliteD1Mock(new Database(":memory:"));
    const d1Custom = createSqliteD1Mock(new Database(":memory:"));
    const fakeEnv = {
      DB: d1Main,
      DB_TARGET: d1Apac,
      ARCHIVE_D1: d1Custom,
      TASK_QUEUE: { send: async () => {}, sendBatch: async () => {} },
      MEDIA_BUCKET: { get: async () => null, put: async () => null, delete: async () => {} },
      AI: { run: async () => ({}) },
    } as unknown as RinEnv;

    const detected = resolveAllD1Bindings(fakeEnv);
    expect(detected.map((d) => ({ name: d.bindingName, isPrimary: d.isPrimary }))).toEqual([
      { name: "DB", isPrimary: true },
      { name: "DB_TARGET", isPrimary: false },
      { name: "ARCHIVE_D1", isPrimary: false },
    ]);
  });

  test("GET /status reports 1 vs 2 bindings and rejects sameBinding & samePhysicalDatabase", async () => {
    const single = await setupMigratorTest({ withTarget: false });
    const status1 = (await (
      await single.req("/v1/admin/db-migrator/status", { headers: single.authHeaders })
    ).json()) as DbMigratorStatusResponse;
    expect(status1.bindings).toHaveLength(1);
    expect(status1.bindings[0]?.tableCount).toBeGreaterThan(0);

    const lightStatus = (await (
      await single.req("/v1/admin/db-migrator/status?light=1", { headers: single.authHeaders })
    ).json()) as DbMigratorStatusResponse;
    expect(lightStatus.bindings).toHaveLength(1);
    expect(lightStatus.bindings[0]?.tableCount).toBe(-1);
    expect(lightStatus.bindings[0]?.totalRows).toBe(-1);
    expect(status1.queueBound).toBe(true);

    const failSingle = await single.req("/v1/admin/db-migrator/start", {
      method: "POST",
      headers: single.authHeaders,
      body: JSON.stringify({ sourceBinding: "DB", targetBinding: "DB" }),
    });
    expect(failSingle.status).toBe(400);

    // Same physical DB bound under two names must be rejected
    const sharedEnv = {
      ...single.env,
      DB_TARGET: single.env.DB,
    } as RinEnv;
    const samePhysRes = await single.api.fetch(
      new Request("https://rin.example/v1/admin/db-migrator/start", {
        method: "POST",
        headers: single.authHeaders,
        body: JSON.stringify({ sourceBinding: "DB", targetBinding: "DB_TARGET" }),
      }),
      sharedEnv,
    );
    expect(samePhysRes.status).toBe(400);
  });

  test("protects non-empty target without overwriteTarget and migrates FK tables, FTS5, and >30-row chunks via Queue", async () => {
    const { sourceSqlite, targetSqlite, queue, env, req, authHeaders } = await setupMigratorTest({
      withTarget: true,
      prefillTarget: true,
    });

    // Seed 32 tags (> COPY_ROW_LIMIT 25 to force multi-chunk keyset pagination) + 1 entry + 1 comment
    const now = new Date().toISOString();
    const insertTag = sourceSqlite.prepare(
      "INSERT INTO tags (slug, name, created_at) VALUES (?, ?, ?)",
    );
    for (let i = 1; i <= 32; i += 1) {
      insertTag.run(`tag-${i}`, `Tag ${i}`, now);
    }

    const entryRes = await req("/v1/admin/entries", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        slug: "apac-migration-guide",
        type: "post",
        status: "published",
        tagSlugs: ["tag-1", "tag-2"],
        translations: [
          {
            locale: "zh-CN",
            title: "Cloudflare D1 亚太迁移指南",
            summary: "通过队列安全迁移",
            contentMd: "# 迁移正文\n\n使用 Queue 分片迁移到 APAC。",
          },
        ],
      }),
    });
    expect(entryRes.status).toBe(201);

    // Non-empty target without overwriteTarget returns 409
    const conflictRes = await req("/v1/admin/db-migrator/start", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ sourceBinding: "DB", targetBinding: "DB_TARGET" }),
    });
    expect(conflictRes.status).toBe(409);

    // Start with overwriteTarget: true
    const startRes = await req("/v1/admin/db-migrator/start", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        sourceBinding: "DB",
        targetBinding: "DB_TARGET",
        overwriteTarget: true,
      }),
    });
    expect(startRes.status).toBe(202);
    expect(queue.messages.length).toBe(1);

    const seenTasks: string[] = [];
    while (queue.messages.length > 0) {
      const msg = queue.messages[0]!;
      seenTasks.push((msg.body as { type: string }).type);
      const batch = queue.messages.splice(0, 1);
      const { handleQueue } = await import("../../../../packages/server/src/runtime.ts");
      await handleQueue(
        { messages: batch } as unknown as MessageBatch<unknown>,
        env,
        {} as ExecutionContext,
        TEST_PLUGINS_WITH_MIGRATOR,
      );
    }

    expect(seenTasks).toContain("db-migrator:prepare");
    expect(seenTasks.filter((t) => t === "db-migrator:copy-chunk").length).toBeGreaterThanOrEqual(
      3,
    );
    expect(seenTasks[seenTasks.length - 1]).toBe("db-migrator:verify");

    const finalStatus = (await (
      await req("/v1/admin/db-migrator/status", { headers: authHeaders })
    ).json()) as DbMigratorStatusResponse;
    expect(finalStatus.job?.status).toBe("completed");
    expect(finalStatus.job?.phase).toBe("completed");
    expect(finalStatus.job?.tables.every((t) => t.verified)).toBe(true);

    // Verify targetDb contents: old table wiped, 32 tags copied, internal job key excluded, FTS5 works
    const legacyExists = targetSqlite!
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'legacy_tbl'")
      .get();
    expect(legacyExists).toBeNull();

    const targetTagsCount = targetSqlite!.prepare("SELECT COUNT(*) AS cnt FROM tags").get() as {
      cnt: number;
    };
    expect(targetTagsCount.cnt).toBe(32);

    const targetJobKey = targetSqlite!
      .prepare("SELECT key FROM site_settings WHERE key = ?")
      .get(DB_MIGRATOR_JOB_KEY);
    expect(targetJobKey).toBeNull();

    const ftsHit = targetSqlite!
      .prepare("SELECT entry_id, title FROM entries_fts WHERE entries_fts MATCH ?")
      .get("Cloudflare") as { entry_id: number; title: string } | undefined;
    expect(ftsHit?.title).toContain("亚太迁移");
  });

  test("POST /cancel stops running migration before next chunk", async () => {
    const { queue, env, req, authHeaders } = await setupMigratorTest({ withTarget: true });

    const startRes = await req("/v1/admin/db-migrator/start", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ sourceBinding: "DB", targetBinding: "DB_TARGET" }),
    });
    expect(startRes.status).toBe(202);

    const cancelRes = await req("/v1/admin/db-migrator/cancel", {
      method: "POST",
      headers: authHeaders,
    });
    expect(cancelRes.status).toBe(200);

    await drainMigratorQueue(queue, env);
    const status = (await (
      await req("/v1/admin/db-migrator/status", { headers: authHeaders })
    ).json()) as DbMigratorStatusResponse;
    expect(status.job?.status).toBe("cancelled");
  });

  test("rin-plugin.json declares queue service capability for AOT dispatch and runs under aotDispatch", async () => {
    const rawManifest = readFileSync(resolve(import.meta.dir, "../../rin-plugin.json"), "utf8");
    const manifest = parse(RinPluginManifestSchema, JSON.parse(rawManifest));
    const aotSource = generateApiDispatchSource([
      {
        manifest,
        serverImport: "./src/server.ts",
        islandImports: [],
        forced: false,
        community: false,
      },
    ]);
    expect(aotSource).toContain('API_QUEUE_PLUGIN_IDS: readonly string[] = ["db-migrator"]');

    const { sourceSqlite, targetSqlite, queue, env, req, authHeaders } = await setupMigratorTest({
      withTarget: true,
    });
    sourceSqlite.prepare("INSERT INTO tags (slug, name) VALUES (?, ?)").run("aot-tag", "AOT Tag");

    const startRes = await req("/v1/admin/db-migrator/start", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ sourceBinding: "DB", targetBinding: "DB_TARGET" }),
    });
    expect(startRes.status).toBe(202);

    const aotDispatch: AotPluginDispatch = {
      resolveRoutePluginIds: () => ["db-migrator"],
      eventSubscribers: {},
      cronPluginIds: [],
      queuePluginIds: ["db-migrator"],
      alwaysActivePluginIds: [],
    };
    const { handleQueue } = await import("../../../../packages/server/src/runtime.ts");
    while (queue.messages.length > 0) {
      const batch = queue.messages.splice(0, queue.messages.length);
      await handleQueue(
        { messages: batch } as unknown as MessageBatch<unknown>,
        env,
        {} as ExecutionContext,
        TEST_PLUGINS_WITH_MIGRATOR,
        [],
        undefined,
        aotDispatch,
      );
    }

    const finalStatus = (await (
      await req("/v1/admin/db-migrator/status", { headers: authHeaders })
    ).json()) as DbMigratorStatusResponse;
    expect(finalStatus.job?.status).toBe("completed");
    expect(finalStatus.job?.copiedRows).toBeGreaterThan(0);

    const row = targetSqlite!.prepare("SELECT name FROM tags WHERE slug = ?").get("aot-tag") as {
      name: string;
    } | null;
    expect(row?.name).toBe("AOT Tag");
  });

  test("falls back to DB_TARGET when DB is unbound and does not throw WeakMap errors when no D1 is bound", async () => {
    const targetSqlite = createMigratedSqlite();
    const fallbackEnv = {
      DB_TARGET: createSqliteD1Mock(targetSqlite),
      TASK_QUEUE: createMockTaskQueue().binding,
    } as unknown as RinEnv;

    const normalized = normalizePrimaryD1Env(fallbackEnv);
    expect(normalized.DB).toBe((fallbackEnv as unknown as Record<string, D1Database>).DB_TARGET!);
    expect(resolveAllD1Bindings(normalized).map((b) => b.bindingName)).toEqual(["DB_TARGET"]);

    const api = createApiApp({ plugins: TEST_PLUGINS_WITH_MIGRATOR });
    const setupRes = await api.fetch(
      new Request("https://rin.example/v1/setup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          siteName: "Fallback DB Site",
          defaultLocale: "zh-CN",
          username: "admin",
          password: "password123",
          mode: "token",
        }),
      }),
      fallbackEnv,
    );
    expect(setupRes.status).toBe(201);
    const { accessToken } = (await setupRes.json()) as AuthTokenResponse;

    const healthRes = await api.fetch(new Request("https://rin.example/v1/health"), fallbackEnv);
    expect(healthRes.status).toBe(200);

    const statusRes = await api.fetch(
      new Request("https://rin.example/v1/admin/db-migrator/status", {
        headers: { Authorization: `Bearer ${accessToken}` },
      }),
      fallbackEnv,
    );
    expect(statusRes.status).toBe(200);
    const statusJson = (await statusRes.json()) as DbMigratorStatusResponse;
    expect(statusJson.bindings.map((b) => b.bindingName)).toEqual(["DB_TARGET"]);

    // Zero D1 bindings must return clean 503 instead of WeakMap TypeError
    expect(() => getIsolateCache(undefined)).not.toThrow();
    const emptyEnv = {} as RinEnv;
    const emptyHealth = await handleHealthRequest(emptyEnv);
    expect(emptyHealth.status).toBe(503);
    const emptyHealthJson = (await emptyHealth.json()) as {
      ok: boolean;
      bindings: { db: boolean };
    };
    expect(emptyHealthJson.ok).toBe(false);
    expect(emptyHealthJson.bindings.db).toBe(false);

    const emptyApiRes = await api.fetch(new Request("https://rin.example/v1/site"), emptyEnv);
    expect(emptyApiRes.status).toBe(503);
    const emptyApiJson = (await emptyApiRes.json()) as { error?: { code?: string } };
    expect(emptyApiJson.error?.code).toBe("DB_NOT_BOUND");
  });
});
