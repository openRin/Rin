import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { type RinEnv, resolveMirrorBucket, resolveR2Bucket } from "@openrin/server";
import { createSqliteD1Mock } from "../../../../../packages/server/src/__tests__/d1-mock.ts";
import { createMockTaskQueue } from "../../../../../packages/server/src/__tests__/test-plugins.ts";
import { buildSafeR2MediaHttpMetadata } from "../../../../../packages/server/src/storage.ts";
import { handleApiRequest } from "../../handlers/api.ts";
import { handleQueue as handleBackgroundQueue } from "../../handlers/background.ts";
import {
  classifyMirrorMutation,
  clearMirrorDirty,
  MIRROR_DIRTY_KEY,
  markMirrorDirty,
  publicPathToR2Key,
  r2KeyToPublicUrl,
  r2KeyToPurgeUrls,
  syncMirrorFull,
  syncMirrorMutation,
} from "../r2-mirror.ts";

async function drainMirrorQueue(queue: ReturnType<typeof createMockTaskQueue>, env: RinEnv) {
  while (queue.messages.length > 0) {
    const batch = queue.messages.splice(0, queue.messages.length);
    await handleBackgroundQueue(
      { messages: batch } as unknown as MessageBatch<unknown>,
      env,
      {} as ExecutionContext,
    );
  }
}

function createFakeMirrorR2() {
  const store = new Map<string, { body: Uint8Array; httpMetadata?: R2HTTPMetadata }>();
  const bucket = {
    store,
    get: async (key: string) => {
      const hit = store.get(key);
      if (!hit) return null;
      return {
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(hit.body);
            controller.close();
          },
        }),
        text: async () => new TextDecoder().decode(hit.body),
        arrayBuffer: async () => hit.body.slice().buffer,
        httpMetadata: hit.httpMetadata,
      };
    },
    put: async (
      key: string,
      value: Uint8Array | string,
      opts?: { httpMetadata?: R2HTTPMetadata },
    ) => {
      const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
      store.set(key, { body: bytes, httpMetadata: opts?.httpMetadata });
      return null;
    },
    delete: async (key: string) => {
      store.delete(key);
    },
  } as unknown as R2Bucket & {
    store: Map<string, { body: Uint8Array; httpMetadata?: R2HTTPMetadata }>;
  };
  return bucket;
}

function setupMirrorDb() {
  const sqlite = new Database(":memory:");
  for (const file of [
    "0000_init.sql",
    "0001_moment_translations.sql",
    "0002_entry_translation_order.sql",
    "0003_analytics_timeseries.sql",
    "0004_default_show_untranslated.sql",
    "0005_media_variants.sql",
  ]) {
    sqlite.exec(
      readFileSync(
        resolve(import.meta.dir, "../../../../../node_modules/@openrin/db/migrations", file),
        "utf8",
      ),
    );
  }
  const now = new Date().toISOString();
  sqlite
    .prepare(
      "INSERT INTO users (id, username, display_name, password_hash, role, status, created_at, updated_at) VALUES (1, 'admin', 'Admin', 'hash', 'admin', 'active', ?, ?)",
    )
    .run(now, now);
  sqlite
    .prepare(
      "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES ('site.initialized', 'true', 1, ?), ('site.name', '\"Rin Mirror\"', 1, ?), ('i18n.config', '{\"defaultLocale\":\"en\",\"enabledLocales\":[\"en\"],\"localePrefixMode\":\"prefix-except-default\",\"showUntranslatedInList\":true}', 1, ?), ('site.page_size', '1', 1, ?)",
    )
    .run(now, now, now, now);

  for (const [id, slug, title] of [
    [1, "first-post", "First Post"],
    [2, "second-post", "Second Post"],
  ] as const) {
    sqlite
      .prepare(
        "INSERT INTO entries (id, slug, type, status, listed, author_id, published_at, created_at, updated_at) VALUES (?, ?, 'post', 'published', 1, 1, ?, ?, ?)",
      )
      .run(id, slug, now, now, now);
    sqlite
      .prepare(
        "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, plain_text, toc_json, features_json, sort_order, updated_at) VALUES (?, 'en', ?, 'Summary', 'Body', '<p>Body</p>', 'Body', '[]', '{}', 0, ?)",
      )
      .run(id, title, now);
  }
  return { sqlite, db: createSqliteD1Mock(sqlite) };
}

describe("R2 Write-Through Mirror", () => {
  test("pure helpers map paths, URLs, and mutation scopes cleanly", () => {
    expect(publicPathToR2Key("/")).toBe("index.html");
    expect(publicPathToR2Key("/post/hello")).toBe("post/hello/index.html");
    expect(publicPathToR2Key("/en/")).toBe("en/index.html");
    expect(publicPathToR2Key("/rss.xml")).toBe("rss.xml");
    expect(publicPathToR2Key("/en/feed.json")).toBe("en/feed.json");

    expect(r2KeyToPublicUrl("https://blog.example.com", "index.html")).toBe(
      "https://blog.example.com/",
    );
    expect(r2KeyToPublicUrl("https://blog.example.com", "post/hello/index.html")).toBe(
      "https://blog.example.com/post/hello",
    );
    expect(r2KeyToPublicUrl("https://blog.example.com", "rss.xml")).toBe(
      "https://blog.example.com/rss.xml",
    );

    expect(classifyMirrorMutation("/api/v1/admin/entries/12", "PATCH", { id: 12 })).toEqual({
      scope: "entry",
      entryId: 12,
    });
    expect(
      classifyMirrorMutation("/api/v1/admin/entries", "POST", { id: 10, type: "page" }),
    ).toEqual({
      scope: "full",
    });
    expect(
      classifyMirrorMutation("/api/v1/admin/entries/10", "DELETE", { ok: true, type: "page" }),
    ).toEqual({
      scope: "full",
    });
    expect(
      classifyMirrorMutation("/api/v1/admin/entries/10", "PUT", {
        id: 10,
        type: "post",
        previousType: "page",
      }),
    ).toEqual({
      scope: "full",
    });
    expect(classifyMirrorMutation("/api/v1/admin/entries/batch", "POST", null)).toEqual({
      scope: "full",
    });
    expect(classifyMirrorMutation("/api/v1/admin/friends/batch", "POST", null)).toEqual({
      scope: "friends",
    });
    expect(classifyMirrorMutation("/api/v1/moments/batch", "POST", null)).toEqual({
      scope: "moments",
    });
    expect(classifyMirrorMutation("/api/v1/admin/media/batch", "POST", null)).toEqual({
      scope: "none",
    });
    expect(classifyMirrorMutation("/api/v1/tokens/batch", "POST", null)).toEqual({
      scope: "none",
    });
    expect(classifyMirrorMutation("/api/v1/admin/comments/3", "PATCH", { entryId: 9 })).toEqual({
      scope: "comment",
      entryId: 9,
    });
    expect(classifyMirrorMutation("/api/v1/analytics/visit", "POST", null)).toEqual({
      scope: "none",
    });
    expect(classifyMirrorMutation("/api/v1/admin/settings", "PATCH", null)).toEqual({
      scope: "full",
    });
  });

  test("resolveMirrorBucket is isolated from resolveR2Bucket and rejects shared bucket references", () => {
    const siteBucket = createFakeMirrorR2();
    const env = { DB: {} as D1Database, SITE_BUCKET: siteBucket } as unknown as RinEnv;
    expect(resolveMirrorBucket(env)?.bindingName).toBe("SITE_BUCKET");
    expect(resolveR2Bucket(env)).toBeNull();

    const sharedRefEnv = {
      DB: {} as D1Database,
      MEDIA_BUCKET: siteBucket,
      SITE_BUCKET: siteBucket,
    } as unknown as RinEnv;
    expect(resolveMirrorBucket(sharedRefEnv)).toBeNull();
  });

  test("buildSafeR2MediaHttpMetadata downgrades HTML/XML and forces attachment on SVG", () => {
    expect(buildSafeR2MediaHttpMetadata("text/html; charset=utf-8")).toEqual({
      contentType: "application/octet-stream",
      contentDisposition: "attachment",
      cacheControl: "public, max-age=31536000, immutable",
    });
    expect(buildSafeR2MediaHttpMetadata("image/svg+xml")).toEqual({
      contentType: "image/svg+xml",
      contentDisposition: "attachment",
      cacheControl: "public, max-age=31536000, immutable",
    });
    expect(buildSafeR2MediaHttpMetadata("image/webp")).toEqual({
      contentType: "image/webp",
      contentDisposition: "inline",
      cacheControl: "public, max-age=31536000, immutable",
    });
  });

  test("syncMirrorFull and incremental entry/comment mutations write and delete R2 keys without static zombies", async () => {
    const { sqlite, db } = setupMirrorDb();
    const siteBucket = createFakeMirrorR2();
    const env = {
      DB: db,
      SITE_BUCKET: siteBucket,
      SITE_ORIGIN: "https://blog.example.com",
    } as unknown as RinEnv;

    const full = await syncMirrorFull(env, "https://blog.example.com");
    expect(full.skipped).toBeUndefined();
    expect(siteBucket.store.has("index.html")).toBe(true);
    expect(siteBucket.store.has("page/2/index.html")).toBe(true);
    expect(siteBucket.store.has("post/first-post/index.html")).toBe(true);
    expect(siteBucket.store.has("post/second-post/index.html")).toBe(true);
    expect(siteBucket.store.has("archive/index.html")).toBe(true);
    expect(siteBucket.store.has("tags/index.html")).toBe(true);
    expect(siteBucket.store.has("rss.xml")).toBe(true);
    expect(siteBucket.store.has("atom.xml")).toBe(true);
    expect(siteBucket.store.has("feed.json")).toBe(true);
    expect(siteBucket.store.has("sitemap.xml")).toBe(true);
    expect(siteBucket.store.has("robots.txt")).toBe(true);
    expect(siteBucket.store.has("_rin_mirror_manifest.json")).toBe(true);
    expect(siteBucket.store.get("index.html")?.httpMetadata?.contentType).toBe(
      "text/html; charset=utf-8",
    );

    // Rename slug on entry 1 -> old key must be deleted, new key written
    sqlite.prepare("UPDATE entries SET slug = 'renamed-post' WHERE id = 1").run();
    const renameRes = await syncMirrorMutation(env, "https://blog.example.com", {
      scope: "entry",
      entryId: 1,
    });
    expect(renameRes.deleted).toBe(1);
    expect(siteBucket.store.has("post/first-post/index.html")).toBe(false);
    expect(siteBucket.store.has("post/renamed-post/index.html")).toBe(true);

    // Unpublish entry 1 -> key must be deleted immediately
    sqlite.prepare("UPDATE entries SET status = 'draft' WHERE id = 1").run();
    const unpubRes = await syncMirrorMutation(env, "https://blog.example.com", {
      scope: "entry",
      entryId: 1,
    });
    expect(unpubRes.deleted).toBe(1);
    expect(siteBucket.store.has("post/renamed-post/index.html")).toBe(false);

    // Comment mutation refreshes only that entry
    const commentRes = await syncMirrorMutation(env, "https://blog.example.com", {
      scope: "comment",
      entryId: 2,
    });
    expect(commentRes.written).toBe(1);
    expect(siteBucket.store.has("post/second-post/index.html")).toBe(true);

    // Unbound SITE_BUCKET returns 400 on /api/v1/admin/mirror/sync (and 401/403 when unauth)
    const { hashPassword } = await import("../../../../../packages/server/src/crypto.ts");
    const hash = await hashPassword("admin123456");
    sqlite.prepare("UPDATE users SET password_hash = ? WHERE id = 1").run(hash);
    const unboundEnv = { DB: db, JWT_SECRET: "secret" } as unknown as RinEnv;
    const loginRes = await handleApiRequest(
      new Request("https://blog.example.com/api/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "admin", password: "admin123456", mode: "token" }),
      }),
      unboundEnv,
    );
    expect(loginRes.status).toBe(200);
    const { accessToken: token } = (await loginRes.json()) as { accessToken: string };

    const unboundSync = await handleApiRequest(
      new Request("https://blog.example.com/api/v1/admin/mirror/sync", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      }),
      unboundEnv,
    );
    expect(unboundSync.status).toBe(400);

    const syncQueue = createMockTaskQueue();
    const syncEnv = {
      ...env,
      JWT_SECRET: "secret",
      TASK_QUEUE: syncQueue.binding,
    } as unknown as RinEnv;
    const boundSync = await handleApiRequest(
      new Request("https://blog.example.com/api/v1/admin/mirror/sync", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      }),
      syncEnv,
    );
    expect(boundSync.status).toBe(202);
    const boundJson = (await boundSync.json()) as { ok: boolean; accepted?: boolean };
    expect(boundJson.ok).toBe(true);
    expect(boundJson.accepted).toBe(true);
    await drainMirrorQueue(syncQueue, syncEnv);
    expect(siteBucket.store.size).toBeGreaterThan(0);

    // Same-origin s3AccessHost must be rejected when SITE_BUCKET mirror is active
    const sameOriginRes = await handleApiRequest(
      new Request("https://blog.example.com/api/v1/admin/settings", {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          sections: {
            storage: {
              s3Endpoint: "",
              s3Bucket: "",
              s3Region: "auto",
              s3AccessHost: "https://blog.example.com",
              s3AccessKeyId: "",
              s3ForcePathStyle: false,
              s3Folder: "",
            },
          },
        }),
      }),
      { ...env, JWT_SECRET: "secret" } as unknown as RinEnv,
    );
    expect(sameOriginRes.status).toBe(400);

    const separateOriginRes = await handleApiRequest(
      new Request("https://blog.example.com/api/v1/admin/settings", {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          sections: {
            storage: {
              s3Endpoint: "",
              s3Bucket: "",
              s3Region: "auto",
              s3AccessHost: "https://media.example.com",
              s3AccessKeyId: "",
              s3ForcePathStyle: false,
              s3Folder: "",
            },
          },
        }),
      }),
      { ...env, JWT_SECRET: "secret" } as unknown as RinEnv,
    );
    expect(separateOriginRes.status).toBe(200);
  });

  test("GET /api/v1/admin/mirror/status reports unbound, uninitialized, and initialized states", async () => {
    const { db } = setupMirrorDb();
    const { hashPassword } = await import("../../../../../packages/server/src/crypto.ts");
    const adminHash = await hashPassword("adminpass123");
    await db
      .prepare("UPDATE users SET password_hash = ? WHERE username = 'admin'")
      .bind(adminHash)
      .run();

    const loginRes = await handleApiRequest(
      new Request("https://blog.example.com/api/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "admin", password: "adminpass123", mode: "token" }),
      }),
      { DB: db, JWT_SECRET: "secret" } as unknown as RinEnv,
    );
    expect(loginRes.status).toBe(200);
    const { accessToken: token } = (await loginRes.json()) as { accessToken: string };

    // 1. Unbound SITE_BUCKET
    const unboundRes = await handleApiRequest(
      new Request("https://blog.example.com/api/v1/admin/mirror/status", {
        headers: { Authorization: `Bearer ${token}` },
      }),
      { DB: db, JWT_SECRET: "secret" } as unknown as RinEnv,
    );
    expect(unboundRes.status).toBe(200);
    expect(await unboundRes.json()).toEqual({
      bound: false,
      bindingName: null,
      initialized: false,
      pageCount: 0,
      epoch: null,
      siteOrigin: null,
      job: null,
      needsRebuild: false,
      dirtyUpdatedAt: null,
    });

    // 2. Bound SITE_BUCKET before initial sync
    const siteBucket = createFakeMirrorR2();
    const boundQueue = createMockTaskQueue();
    const boundEnv = {
      DB: db,
      SITE_BUCKET: siteBucket,
      SITE_ORIGIN: "https://blog.example.com",
      JWT_SECRET: "secret",
      TASK_QUEUE: boundQueue.binding,
    } as unknown as RinEnv;

    const uninitRes = await handleApiRequest(
      new Request("https://blog.example.com/api/v1/admin/mirror/status", {
        headers: { Authorization: `Bearer ${token}` },
      }),
      boundEnv,
    );
    expect(uninitRes.status).toBe(200);
    expect(await uninitRes.json()).toEqual({
      bound: true,
      bindingName: "SITE_BUCKET",
      initialized: false,
      pageCount: 0,
      epoch: null,
      siteOrigin: "https://blog.example.com",
      job: null,
      needsRebuild: false,
      dirtyUpdatedAt: null,
    });

    // 3. After POST /api/v1/admin/mirror/sync
    const syncRes = await handleApiRequest(
      new Request("https://blog.example.com/api/v1/admin/mirror/sync", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      }),
      boundEnv,
    );
    expect(syncRes.status).toBe(202);
    await drainMirrorQueue(boundQueue, boundEnv);

    const initRes = await handleApiRequest(
      new Request("https://blog.example.com/api/v1/admin/mirror/status", {
        headers: { Authorization: `Bearer ${token}` },
      }),
      boundEnv,
    );
    expect(initRes.status).toBe(200);
    const initJson = (await initRes.json()) as {
      bound: boolean;
      bindingName: string;
      initialized: boolean;
      pageCount: number;
      epoch: number | null;
      siteOrigin: string | null;
    };
    expect(initJson.bound).toBe(true);
    expect(initJson.bindingName).toBe("SITE_BUCKET");
    expect(initJson.initialized).toBe(true);
    expect(initJson.pageCount).toBeGreaterThan(0);
    expect(initJson.epoch).toBeGreaterThanOrEqual(1);
    expect(initJson.siteOrigin).toBe("https://blog.example.com");

    // 4. Background sync (?background=1) returns 202 immediately and tracks progress to completion
    const bgRes = await handleApiRequest(
      new Request("https://blog.example.com/api/v1/admin/mirror/sync?background=1", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      }),
      boundEnv,
    );
    expect(bgRes.status).toBe(202);
    const bgJson = (await bgRes.json()) as {
      accepted: boolean;
      background: boolean;
      job: { status: string };
    };
    expect(bgJson.accepted).toBe(true);
    expect(bgJson.background).toBe(true);
    expect(bgJson.job.status).toBe("running");

    await drainMirrorQueue(boundQueue, boundEnv);

    const afterBgRes = await handleApiRequest(
      new Request("https://blog.example.com/api/v1/admin/mirror/status", {
        headers: { Authorization: `Bearer ${token}` },
      }),
      boundEnv,
    );
    expect(afterBgRes.status).toBe(200);
    const afterBgJson = (await afterBgRes.json()) as {
      initialized: boolean;
      job: { status: string; total: number; completed: number; written: number } | null;
    };
    expect(afterBgJson.initialized).toBe(true);
    expect(afterBgJson.job?.status).toBe("completed");
    expect(afterBgJson.job?.total).toBeGreaterThan(0);
    expect(afterBgJson.job?.completed).toBe(afterBgJson.job?.total);
    expect(afterBgJson.job?.written).toBeGreaterThan(0);
  });

  test("classifyMirrorMutation triggers full mirror sync for demo-mode seed", () => {
    expect(
      classifyMirrorMutation("/api/v1/plugins/demo-mode/seed", "POST", {
        seeded: true,
        cacheEpoch: 1,
      }),
    ).toEqual({ scope: "full" });
  });

  test("creating or deleting a listed page refreshes nav across existing post pages in R2 mirror", async () => {
    const { sqlite, db } = setupMirrorDb();
    const siteBucket = createFakeMirrorR2();
    const env = {
      DB: db,
      SITE_BUCKET: siteBucket,
      SITE_ORIGIN: "https://blog.example.com",
    } as unknown as RinEnv;

    const { invalidateIsolateCaches } = await import("../isolate-cache.ts");
    invalidateIsolateCaches();
    await syncMirrorFull(env, "https://blog.example.com");
    const initialPostHtml = await (await siteBucket.get("post/second-post/index.html"))!.text();
    expect(initialPostHtml).not.toContain('href="/about"');

    const now = new Date().toISOString();
    sqlite
      .prepare(
        "INSERT INTO entries (id, slug, type, status, listed, author_id, published_at, created_at, updated_at) VALUES (10, 'about', 'page', 'published', 1, 1, ?, ?, ?)",
      )
      .run(now, now, now);
    sqlite
      .prepare(
        "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, plain_text, toc_json, features_json, sort_order, updated_at) VALUES (10, 'en', 'About', 'About', 'Hello', '<p>Hello</p>', 'Hello', '[]', '{}', 0, ?)",
      )
      .run(now);

    invalidateIsolateCaches();
    await syncMirrorMutation(env, "https://blog.example.com", {
      scope: "entry",
      entryId: 10,
    });
    expect(siteBucket.store.has("about/index.html")).toBe(true);
    const updatedPostHtml = await (await siteBucket.get("post/second-post/index.html"))!.text();
    expect(updatedPostHtml).toContain('href="/about"');

    sqlite.prepare("DELETE FROM entry_translations WHERE entry_id = 10").run();
    sqlite.prepare("DELETE FROM entries WHERE id = 10").run();

    invalidateIsolateCaches();
    await syncMirrorMutation(env, "https://blog.example.com", {
      scope: "entry",
      entryId: 10,
    });
    expect(siteBucket.store.has("about/index.html")).toBe(false);
    const cleanedPostHtml = await (await siteBucket.get("post/second-post/index.html"))!.text();
    expect(cleanedPostHtml).not.toContain('href="/about"');
  });

  test("chunked mirror:render-batch chains batches and finalizes manifest via mirror:finalize", async () => {
    const { db } = await setupMirrorDb();
    const siteBucket = createFakeMirrorR2();
    const queue = createMockTaskQueue();
    const env = {
      DB: db,
      SITE_BUCKET: siteBucket,
      SITE_ORIGIN: "https://blog.example.com",
      TASK_QUEUE: queue.binding,
    } as unknown as RinEnv;

    await queue.binding.send({
      type: "mirror:sync",
      data: {
        origin: "https://blog.example.com",
        cacheScopeHeader: "full",
        trackProgress: true,
        startedAt: new Date().toISOString(),
      },
    });

    const seenTypes: string[] = [];
    while (queue.messages.length > 0) {
      const msg = queue.messages.shift()!;
      const body = msg.body as { type: string };
      seenTypes.push(body.type);
      await handleBackgroundQueue(
        { messages: [msg] } as unknown as MessageBatch<unknown>,
        env,
        {} as ExecutionContext,
      );
    }

    expect(seenTypes[0]).toBe("mirror:sync");
    expect(seenTypes.filter((t) => t === "mirror:render-batch").length).toBeGreaterThanOrEqual(2);
    expect(seenTypes[seenTypes.length - 1]).toBe("mirror:finalize");
    expect(siteBucket.store.has("_rin_mirror_manifest.json")).toBe(true);
    expect(siteBucket.store.has("index.html")).toBe(true);
  });

  test("r2KeyToPurgeUrls expands clean URL, trailing slash, and index.html variants", () => {
    expect(r2KeyToPurgeUrls("https://blog.example.com", "index.html")).toEqual([
      "https://blog.example.com/",
      "https://blog.example.com/index.html",
    ]);
    expect(r2KeyToPurgeUrls("https://blog.example.com", "archive/index.html")).toEqual([
      "https://blog.example.com/archive",
      "https://blog.example.com/archive/",
      "https://blog.example.com/archive/index.html",
    ]);
    expect(r2KeyToPurgeUrls("https://blog.example.com", "rss.xml")).toEqual([
      "https://blog.example.com/rss.xml",
    ]);
  });

  test("incremental entry sync sets must-revalidate, renders homepage immediately, and defers mirror sync until compile completes", async () => {
    const { sqlite, db } = setupMirrorDb();
    const siteBucket = createFakeMirrorR2();
    const queue = createMockTaskQueue();
    const { hashPassword } = await import("../../../../../packages/server/src/crypto.ts");
    const hash = await hashPassword("admin123456");
    sqlite.prepare("UPDATE users SET password_hash = ? WHERE id = 1").run(hash);

    const env = {
      DB: db,
      SITE_BUCKET: siteBucket,
      SITE_ORIGIN: "https://blog.example.com",
      JWT_SECRET: "secret",
      TASK_QUEUE: queue.binding,
    } as unknown as RinEnv;

    const { invalidateIsolateCaches } = await import("../isolate-cache.ts");
    invalidateIsolateCaches();
    await syncMirrorFull(env, "https://blog.example.com");
    expect(siteBucket.store.get("index.html")?.httpMetadata?.cacheControl).toBe("no-cache");

    // Custom r2.cache setting in D1 controls HTML & Feed Cache-Control headers and refreshes admin/index.html favicon
    sqlite
      .prepare(
        "INSERT OR REPLACE INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 0, datetime('now'))",
      )
      .run(
        "r2.cache",
        JSON.stringify({
          html: { policy: "public", maxAge: 120, sMaxAge: 600 },
          feeds: { policy: "no-cache" },
          media: { policy: "immutable", maxAge: 86400 },
        }),
      );
    sqlite
      .prepare(
        "INSERT OR REPLACE INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 1, datetime('now'))",
      )
      .run("site.favicon", JSON.stringify("/blob/uploads/fav.webp"));
    await siteBucket.put(
      "admin/index.html",
      '<html><head><link rel="icon" href="data:," /></head></html>',
      { httpMetadata: { contentType: "text/html; charset=utf-8", cacheControl: "no-cache" } },
    );

    await syncMirrorFull(env, "https://blog.example.com");
    expect(siteBucket.store.get("index.html")?.httpMetadata?.cacheControl).toBe(
      "public, max-age=120, s-maxage=600",
    );
    expect(siteBucket.store.get("rss.xml")?.httpMetadata?.cacheControl).toBe("no-cache");
    const adminHtml = new TextDecoder().decode(siteBucket.store.get("admin/index.html")?.body);
    expect(adminHtml).toContain(
      '<link rel="icon" href="/blob/uploads/fav.webp" type="image/webp" />',
    );

    // Reset r2.cache back to default for the remaining incremental sync assertions
    sqlite.prepare("DELETE FROM site_settings WHERE key = 'r2.cache'").run();

    const loginRes = await handleApiRequest(
      new Request("https://blog.example.com/api/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "admin", password: "admin123456", mode: "token" }),
      }),
      env,
    );
    const { accessToken: token } = (await loginRes.json()) as { accessToken: string };

    // 1. Title-only edit on entry 2 (on page 1 because page_size=1, ordered by id DESC) -> immediate mirror:sync
    const titleEditRes = await handleApiRequest(
      new Request("https://blog.example.com/api/v1/admin/entries/2", {
        method: "PUT",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          slug: "second-post",
          type: "post",
          status: "published",
          listed: true,
          translations: [
            {
              locale: "en",
              title: "Updated Title Fast",
              summary: "Summary",
              contentMd: "Body",
            },
          ],
        }),
      }),
      env,
    );
    expect(titleEditRes.status).toBe(200);
    expect(titleEditRes.headers.get("X-Rin-Mirror-Deferred")).toBeNull();
    expect(titleEditRes.headers.get("X-Rin-Mirror-Rebuild-Required")).toBeNull();
    expect(queue.messages.length).toBe(1);
    expect((queue.messages[0]!.body as { type: string }).type).toBe("mirror:sync");

    // Processing just the initial mirror:sync message must update index.html immediately
    const firstMsg = queue.messages.shift()!;
    await handleBackgroundQueue(
      { messages: [firstMsg] } as unknown as MessageBatch<unknown>,
      env,
      {} as ExecutionContext,
    );
    const updatedIdx = await (await siteBucket.get("index.html"))!.text();
    expect(updatedIdx).toContain("Updated Title Fast");
    await drainMirrorQueue(queue, env);

    // 2. Content edit (removing image) -> defers mirror:sync until entries:compile-translation completes
    const contentEditRes = await handleApiRequest(
      new Request("https://blog.example.com/api/v1/admin/entries/2", {
        method: "PUT",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          slug: "second-post",
          type: "post",
          status: "published",
          listed: true,
          translations: [
            {
              locale: "en",
              title: "Updated Title Fast",
              summary: "Summary",
              contentMd: "Clean Body Without Image",
              renderedHtml: "<p>Clean Body Without Image</p>",
              renderVersion: 3,
              renderMode: "browser-full",
            },
          ],
        }),
      }),
      env,
    );
    expect(contentEditRes.status).toBe(200);
    expect(contentEditRes.headers.get("X-Rin-Mirror-Deferred")).toBe("1");
    expect(queue.messages.length).toBe(1);
    expect((queue.messages[0]!.body as { type: string }).type).toBe("entries:compile-translation");

    await drainMirrorQueue(queue, env);
    const updatedPost = await (await siteBucket.get("post/second-post/index.html"))!.text();
    expect(updatedPost).toContain("Clean Body Without Image");

    // 3. Full-scope mutation (e.g. site settings) marks mirror dirty without auto-enqueuing mirror:sync
    const settingsPatchRes = await handleApiRequest(
      new Request("https://blog.example.com/api/v1/admin/settings", {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ siteName: "Updated Blog Name" }),
      }),
      env,
    );
    expect(settingsPatchRes.status).toBe(200);
    expect(settingsPatchRes.headers.get("X-Rin-Mirror-Rebuild-Required")).toBe("1");
    expect(queue.messages.length).toBe(0);
    expect(siteBucket.store.has(MIRROR_DIRTY_KEY)).toBe(true);

    const statusDirtyRes = await handleApiRequest(
      new Request("https://blog.example.com/api/v1/admin/mirror/status", {
        headers: { Authorization: `Bearer ${token}` },
      }),
      env,
    );
    expect(statusDirtyRes.status).toBe(200);
    const statusDirty = (await statusDirtyRes.json()) as {
      needsRebuild?: boolean;
      dirtyUpdatedAt?: string | null;
    };
    expect(statusDirty.needsRebuild).toBe(true);
    expect(typeof statusDirty.dirtyUpdatedAt).toBe("string");

    // 4. Explicit manual full mirror sync clears dirty marker
    const manualSyncRes = await handleApiRequest(
      new Request("https://blog.example.com/api/v1/admin/mirror/sync", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      }),
      env,
    );
    expect(manualSyncRes.status).toBe(202);
    await drainMirrorQueue(queue, env);
    expect(siteBucket.store.has(MIRROR_DIRTY_KEY)).toBe(false);

    const statusCleanRes = await handleApiRequest(
      new Request("https://blog.example.com/api/v1/admin/mirror/status", {
        headers: { Authorization: `Bearer ${token}` },
      }),
      env,
    );
    const statusClean = (await statusCleanRes.json()) as {
      needsRebuild?: boolean;
      dirtyUpdatedAt?: string | null;
    };
    expect(statusClean.needsRebuild).toBe(false);
    expect(statusClean.dirtyUpdatedAt).toBeNull();

    // 5. clearMirrorDirty preserves newer dirty markers created while a rebuild was in flight
    await markMirrorDirty(siteBucket as unknown as R2Bucket, "PATCH /api/v1/admin/theme");
    await clearMirrorDirty(
      siteBucket as unknown as R2Bucket,
      new Date(Date.now() - 60_000).toISOString(),
    );
    expect(siteBucket.store.has(MIRROR_DIRTY_KEY)).toBe(true);
    await clearMirrorDirty(siteBucket as unknown as R2Bucket);
    expect(siteBucket.store.has(MIRROR_DIRTY_KEY)).toBe(false);

    expect(classifyMirrorMutation("/api/v1/admin/notifications", "POST", null)).toEqual({
      scope: "none",
    });

    // 6. Real Worker API handler accepts full modules map including renderer-jsx and themes
    const fullSettingsRes = await handleApiRequest(
      new Request("https://blog.example.com/api/v1/admin/settings", {
        headers: { Authorization: `Bearer ${token}` },
      }),
      env,
    );
    expect(fullSettingsRes.status).toBe(200);
    const fullSettings = (await fullSettingsRes.json()) as {
      modules: Record<string, boolean>;
    };
    expect(fullSettings.modules["renderer-jsx"]).toBe(true);
    const patchModulesRes = await handleApiRequest(
      new Request("https://blog.example.com/api/v1/admin/modules", {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          modules: { ...fullSettings.modules, moments: false },
        }),
      }),
      env,
    );
    expect(patchModulesRes.status).toBe(200);
  });
});
