import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { RinEnv } from "@openrin/server";
import { createApiApp } from "@openrin/server";
import { hashPassword } from "@openrin/server/crypto";
import { createSqliteD1Mock } from "./d1-mock.ts";
import { createMockTaskQueue, drainMockTaskQueue, TEST_BUILTIN_PLUGINS } from "./test-plugins.ts";

function wrapDbWithParamLimit(db: D1Database, maxAllowedParams: number) {
  let maxObservedParams = 0;
  const wrapStmt = (stmt: D1PreparedStatement): D1PreparedStatement => {
    const origBind = stmt.bind.bind(stmt);
    stmt.bind = (...values: unknown[]) => {
      if (values.length > maxObservedParams) maxObservedParams = values.length;
      if (values.length > maxAllowedParams) {
        throw new Error(`D1 param limit exceeded: ${values.length} > ${maxAllowedParams}`);
      }
      return wrapStmt(origBind(...values));
    };
    return stmt;
  };
  const proxy = {
    ...db,
    prepare: (query: string) => wrapStmt(db.prepare(query)),
    withSession(constraint?: string) {
      const sess = (db as unknown as { withSession: (c?: string) => D1Database }).withSession(
        constraint,
      );
      return wrapDbWithParamLimit(sess, maxAllowedParams).db;
    },
  } as unknown as D1Database;
  return { db: proxy, getMaxParams: () => maxObservedParams };
}

async function setupEnv(maxParams = 80) {
  const sqlite = new Database(":memory:");
  for (const file of [
    "../../migrations/0000_init.sql",
    "../../migrations/0001_moment_translations.sql",
    "../../migrations/0002_entry_translation_order.sql",
    "../../migrations/0005_media_variants.sql",
  ]) {
    sqlite.exec(readFileSync(resolve(import.meta.dir, file), "utf8"));
  }
  sqlite.exec(
    "CREATE TABLE IF NOT EXISTS media_references (id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, media_key TEXT NOT NULL, ref_kind TEXT NOT NULL, ref_id INTEGER NOT NULL DEFAULT 0, ref_label TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT '');",
  );

  const now = new Date().toISOString();
  const adminHash = await hashPassword("admin123456");
  sqlite.run(
    "INSERT INTO users (id, username, display_name, password_hash, role, status, created_at, updated_at) VALUES (1, 'admin', 'Admin', ?, 'admin', 'active', ?, ?)",
    [adminHash, now, now],
  );
  const settingStmt = sqlite.prepare(
    "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, ?, ?)",
  );
  settingStmt.run("site.initialized", "true", 1, now);
  settingStmt.run(
    "ai.config",
    JSON.stringify({ apiUrl: "https://ai.example/v1", apiKey: "sk-test", model: "gpt-test" }),
    0,
    now,
  );
  settingStmt.run(
    "i18n.config",
    JSON.stringify({ defaultLocale: "zh-CN", enabledLocales: ["zh-CN", "en"] }),
    1,
    now,
  );
  settingStmt.run("media.refs_indexed", "true", 0, now);

  const deletedKeys: string[] = [];
  const tracked = wrapDbWithParamLimit(createSqliteD1Mock(sqlite), maxParams);
  const queue = createMockTaskQueue();
  const app = createApiApp({ plugins: TEST_BUILTIN_PLUGINS });
  const env: RinEnv = {
    DB: tracked.db,
    JWT_SECRET: "test-jwt-secret-key-at-least-32-chars-long",
    TASK_QUEUE: queue.binding,
    MEDIA_BUCKET: {
      async get() {
        return null;
      },
      async put() {
        return null;
      },
      async delete(key: string | string[]) {
        deletedKeys.push(...(Array.isArray(key) ? key : [key]));
      },
    } as unknown as R2Bucket,
  };

  const loginRes = await app.fetch(
    new Request("https://rin.example/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "admin123456", mode: "token" }),
    }),
    env,
  );
  const { accessToken } = (await loginRes.json()) as { accessToken: string };
  const authPost = (path: string, body?: unknown) =>
    app.fetch(
      new Request(`https://rin.example${path}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      }),
      env,
    );
  const seedEntries = (count: number, status: "draft" | "published", locale: string) => {
    const ids: number[] = [];
    const eStmt = sqlite.prepare(
      "INSERT INTO entries (id, slug, type, status, pinned, listed, author_id, created_at, updated_at) VALUES (?, ?, 'post', ?, 0, 1, 1, ?, ?)",
    );
    const tStmt = sqlite.prepare(
      "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, toc_json, features_json, render_version, render_mode, plain_text, updated_at) VALUES (?, ?, ?, 'sum', 'body', '<p>body</p>', '[]', '{}', 1, 'browser-full', 'body', ?)",
    );
    for (let i = 1; i <= count; i++) {
      ids.push(i);
      eStmt.run(i, `${status}-${i}`, status, now, now);
      tStmt.run(i, locale, `Title ${i}`, now);
    }
    return ids;
  };
  return {
    sqlite,
    app,
    env,
    queue,
    deletedKeys,
    accessToken,
    now,
    authPost,
    seedEntries,
    getMaxParams: tracked.getMaxParams,
  };
}

describe("Batch hardening & TASK_QUEUE offload", () => {
  test("POST /v1/admin/entries/translate-batch chunks 120 entryIds <= 80 params and rejects >1000", async () => {
    const { app, env, queue, accessToken, authPost, seedEntries, getMaxParams } =
      await setupEnv(80);
    const entryIds = seedEntries(120, "published", "zh-CN");

    const res = await authPost("/v1/admin/entries/translate-batch", {
      entryIds,
      type: "post",
      targetLocales: ["en"],
    });
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({
      ok: true,
      mode: "queue",
      queuedTasks: 120,
      entryCount: 120,
    });
    expect(queue.messages.length).toBe(120);
    expect(getMaxParams()).toBeLessThanOrEqual(80);

    const overLimit = await authPost("/v1/admin/entries/translate-batch", {
      entryIds: Array.from({ length: 1001 }, (_, idx) => idx + 1),
    });
    expect(overLimit.status).toBe(400);

    const listRes = await app.fetch(
      new Request("https://rin.example/v1/admin/entries?limit=100&offset=0", {
        headers: { Authorization: `Bearer ${accessToken}` },
      }),
      env,
    );
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as {
      items: Array<{ translations: unknown[] }>;
      total: number;
    };
    expect(listJson.total).toBe(120);
    expect(listJson.items.length).toBe(100);
    expect(listJson.items.every((item) => item.translations.length === 1)).toBe(true);
    expect(getMaxParams()).toBeLessThanOrEqual(80);
  });

  test("POST /v1/admin/media/batch and /cleanup-unused offload >40 assets to media:batch-delete queue", async () => {
    const { sqlite, env, queue, deletedKeys, now, authPost } = await setupEnv(80);
    const assetIds: number[] = [];
    const assetStmt = sqlite.prepare(
      "INSERT INTO media_assets (id, key, url, mime_type, size_bytes, storage_backend, uploader_id, created_at) VALUES (?, ?, ?, 'image/png', 100, 'r2', 1, ?)",
    );
    const refStmt = sqlite.prepare(
      "INSERT INTO media_references (media_key, ref_kind, ref_id, ref_label, updated_at) VALUES (?, 'entry', ?, 'Post', ?)",
    );
    for (let i = 1; i <= 45; i++) {
      assetIds.push(i);
      const key = `uploads/2026/01/img-${i}.png`;
      assetStmt.run(i, key, `/blob/${key}`, now);
      refStmt.run(key, i, now);
    }

    const res = await authPost("/v1/admin/media/batch", { ids: assetIds, action: "delete" });
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({
      ok: true,
      mode: "queue",
      queuedCount: 45,
      deletedCount: 0,
    });
    const bodies = queue.messages.map(
      (m) => m.body as { type: string; data: { assetIds: number[] } },
    );
    expect(bodies.map((b) => [b.type, b.data.assetIds.length])).toEqual([
      ["media:batch-delete", 40],
      ["media:batch-delete", 5],
    ]);

    await drainMockTaskQueue(queue, env);
    expect(sqlite.prepare("SELECT COUNT(*) AS cnt FROM media_assets").get()).toEqual({ cnt: 0 });
    expect(sqlite.prepare("SELECT COUNT(*) AS cnt FROM media_references").get()).toEqual({
      cnt: 0,
    });
    expect(deletedKeys.length).toBe(45);

    for (let i = 101; i <= 145; i++) {
      const key = `uploads/2026/01/unused-${i}.png`;
      assetStmt.run(i, key, `/blob/${key}`, now);
    }
    const cleanupRes = await authPost("/v1/admin/media/cleanup-unused");
    expect(cleanupRes.status).toBe(202);
    expect(await cleanupRes.json()).toMatchObject({
      ok: true,
      mode: "queue",
      queuedCount: 45,
      deletedCount: 0,
    });
    await drainMockTaskQueue(queue, env);
    expect(sqlite.prepare("SELECT COUNT(*) AS cnt FROM media_assets").get()).toEqual({ cnt: 0 });
  });

  test("POST /v1/admin/friends/localize-avatars (>15) and /v1/admin/entries/batch (>40 publish) offload to TASK_QUEUE", async () => {
    const { sqlite, env, queue, now, authPost, seedEntries } = await setupEnv(80);
    const friendIds: number[] = [];
    const friendStmt = sqlite.prepare(
      "INSERT INTO friends (id, name, description, avatar_url, site_url, status, sort_order, created_at, updated_at) VALUES (?, ?, '', ?, ?, 'approved', 0, ?, ?)",
    );
    for (let i = 1; i <= 20; i++) {
      friendIds.push(i);
      friendStmt.run(
        i,
        `F${i}`,
        `https://cdn.example/a${i}.png`,
        `https://f${i}.example`,
        now,
        now,
      );
    }
    const locRes = await authPost("/v1/admin/friends/localize-avatars", { ids: friendIds });
    expect(locRes.status).toBe(202);
    expect(await locRes.json()).toMatchObject({ ok: true, mode: "queue", queuedCount: 20 });
    const locBodies = queue.messages.map(
      (m) => m.body as { type: string; data: { ids: number[] } },
    );
    expect(locBodies.map((b) => [b.type, b.data.ids.length])).toEqual([
      ["friends:localize-avatars", 10],
      ["friends:localize-avatars", 10],
    ]);
    queue.messages.length = 0;

    const entryIds = seedEntries(45, "draft", "en");
    const pubRes = await authPost("/v1/admin/entries/batch", { ids: entryIds, action: "publish" });
    expect(pubRes.status).toBe(200);
    const searchMsgs = queue.messages.filter(
      (m) => (m.body as { type?: string }).type === "search:sync-fts-batch",
    );
    expect(searchMsgs.length).toBe(2);
    await drainMockTaskQueue(queue, env);
    expect(sqlite.prepare("SELECT COUNT(*) AS cnt FROM entries_fts").get()).toEqual({ cnt: 45 });
  });
});
