import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type {
  AdminEntryDetailDTO,
  RerenderStaleEntriesResponse,
  StaleRendersResponse,
} from "@openrin/blog-core/contracts";
import type { AuthTokenResponse, MediaAssetDTO } from "@openrin/contracts";
import { RENDER_VERSION } from "@openrin/markdown/edge";
import { createApiApp, type RinEnv } from "@openrin/server";
import { createPublicMetaApp } from "@openrin/server/meta";
import { handleQueue } from "@openrin/server/runtime";
import { createPresignedS3PutUrl } from "@openrin/server/storage";
import { createSqliteD1Mock } from "./d1-mock.ts";
import { createMockTaskQueue, drainMockTaskQueue, TEST_BUILTIN_PLUGINS } from "./test-plugins.ts";

function createMockR2Bucket() {
  const store = new Map<string, { body: Uint8Array; contentType: string }>();
  const bucket = {
    async put(
      key: string,
      value: ArrayBuffer | Uint8Array,
      options?: { httpMetadata?: { contentType?: string } },
    ) {
      const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
      store.set(key, {
        body: bytes,
        contentType: options?.httpMetadata?.contentType ?? "application/octet-stream",
      });
    },
    async get(key: string) {
      const item = store.get(key);
      if (!item) return null;
      return {
        body: item.body,
        httpMetadata: { contentType: item.contentType },
      };
    },
    async head(key: string) {
      const item = store.get(key);
      if (!item) return null;
      return {
        size: item.body.byteLength,
        httpMetadata: { contentType: item.contentType },
      };
    },
    async delete(keys: string | string[]) {
      for (const k of Array.isArray(keys) ? keys : [keys]) {
        store.delete(k);
      }
    },
  };
  return { bucket: bucket as unknown as R2Bucket, store };
}

async function setupEntriesEnv() {
  const sqlite = new Database(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  const initSql = readFileSync(resolve(import.meta.dir, "../../migrations/0000_init.sql"), "utf8");
  const momentsSql = readFileSync(
    resolve(import.meta.dir, "../../migrations/0001_moment_translations.sql"),
    "utf8",
  );
  sqlite.exec(initSql);
  sqlite.exec(momentsSql);
  sqlite.exec(
    readFileSync(
      resolve(import.meta.dir, "../../migrations/0002_entry_translation_order.sql"),
      "utf8",
    ),
  );
  sqlite.exec(
    readFileSync(resolve(import.meta.dir, "../../migrations/0005_media_variants.sql"), "utf8"),
  );

  const mockR2 = createMockR2Bucket();
  const mockQueue = createMockTaskQueue();
  const env: RinEnv = {
    DB: createSqliteD1Mock(sqlite),
    MEDIA_BUCKET: mockR2.bucket,
    TASK_QUEUE: mockQueue.binding,
  };

  const api = createApiApp({ plugins: TEST_BUILTIN_PLUGINS });
  const meta = createPublicMetaApp();

  const req = async (path: string, init?: RequestInit) => {
    const res = await api.fetch(new Request(`https://rin.example${path}`, init), env);
    if (mockQueue.messages.length > 0) {
      await drainMockTaskQueue(mockQueue, env);
    }
    return res;
  };

  const setupBody = (await (
    await req("/v1/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        siteName: "Rin Test",
        defaultLocale: "zh-CN",
        username: "admin",
        password: "password123",
        mode: "token",
      }),
    })
  ).json()) as AuthTokenResponse;

  return { sqlite, env, api, meta, req, adminToken: setupBody.accessToken! };
}

describe("@openrin/server Entries CRUD, XSS Sanitization, FTS5 Sync, and R2 Media", () => {
  test("creates multi-lingual entry, strips XSS, syncs FTS5, and enforces author ownership", async () => {
    const { sqlite, req, adminToken } = await setupEntriesEnv();
    const adminHeaders = {
      Authorization: `Bearer ${adminToken}`,
      "Content-Type": "application/json",
    };

    // Create an author user
    await req("/v1/users", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({ username: "author1", password: "password123", role: "author" }),
    });
    const authorLogin = (await (
      await req("/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "author1", password: "password123", mode: "token" }),
      })
    ).json()) as AuthTokenResponse;
    const authorHeaders = {
      Authorization: `Bearer ${authorLogin.accessToken}`,
      "Content-Type": "application/json",
    };

    // Admin creates entry with browser pre-rendered HTML containing an XSS payload
    const createRes = await req("/v1/admin/entries", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        slug: "hello-edge",
        type: "post",
        status: "published",
        tagSlugs: ["Cloudflare", "Astro"],
        translations: [
          {
            locale: "zh-CN",
            title: "边缘计算入门",
            summary: "关于 Cloudflare Workers",
            contentMd: "# 标题\n\n正文",
            renderedHtml: '<h1>标题</h1><script>alert("xss")</script><p onclick="evil()">正文</p>',
            renderMode: "edge-fallback",
            renderVersion: RENDER_VERSION,
          },
          {
            locale: "en",
            title: "Hello Edge",
            summary: "Edge runtime guide",
            contentMd: "# Intro\n\nEdge guide",
          },
        ],
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { id: number; cacheEpoch: number };
    expect(created.cacheEpoch).toBe(2);

    // Verify XSS stripped and edge fallback applied to en translation
    const detailRes = await req(`/v1/admin/entries/${created.id}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as AdminEntryDetailDTO;
    const zh = detail.translations.find((t) => t.locale === "zh-CN")!;
    const en = detail.translations.find((t) => t.locale === "en")!;
    expect(zh.renderedHtml).not.toContain("<script");
    expect(zh.renderedHtml).not.toContain("onclick");
    expect(zh.renderMode).toBe("edge-fallback");
    expect(en.renderMode).toBe("edge-fallback");

    // Check FTS5 populated for both locales
    const ftsHits = sqlite
      .prepare("SELECT locale FROM entries_fts WHERE entries_fts MATCH ?")
      .all("Cloudflare") as Array<{ locale: string }>;
    expect(ftsHits).toHaveLength(1);
    expect(ftsHits[0]?.locale).toBe("zh-CN");

    // Both translations are at RENDER_VERSION (edge-fallback is not stale on its own)
    const freshStaleBody = (await (
      await req("/v1/admin/entries/stale-renders", {
        headers: { Authorization: `Bearer ${adminToken}` },
      })
    ).json()) as StaleRendersResponse;
    expect(freshStaleBody.items).toHaveLength(0);
    expect(freshStaleBody.outdatedCount).toBe(0);
    expect(freshStaleBody.minCachedVersion).toBeNull();

    // Downgrade EN translation to simulate an older render_version and confirm rerender upgrades it
    sqlite
      .prepare(
        "UPDATE entry_translations SET render_version = ? WHERE entry_id = ? AND locale = 'en'",
      )
      .run(RENDER_VERSION - 1, created.id);

    const staleBody = (await (
      await req("/v1/admin/entries/stale-renders", {
        headers: { Authorization: `Bearer ${adminToken}` },
      })
    ).json()) as StaleRendersResponse;
    expect(staleBody.items).toHaveLength(1);
    expect(staleBody.items[0]?.locale).toBe("en");
    expect(staleBody.currentRenderVersion).toBe(RENDER_VERSION);
    expect(staleBody.outdatedCount).toBe(1);
    expect(staleBody.minCachedVersion).toBe(RENDER_VERSION - 1);

    const rerenderRes = await req("/v1/admin/entries/stale-renders/rerender", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({ batchSize: 10 }),
    });
    expect(rerenderRes.status).toBe(200);
    const rerenderBody = (await rerenderRes.json()) as RerenderStaleEntriesResponse;
    expect(rerenderBody.processed).toBe(1);
    expect(rerenderBody.failed).toBe(0);
    expect(rerenderBody.remaining).toBe(0);
    expect(rerenderBody.currentRenderVersion).toBe(RENDER_VERSION);

    // Passing a newer client targetVersion flags cached entries as outdated
    const upgradeCheck = (await (
      await req(`/v1/admin/entries/stale-renders?targetVersion=${RENDER_VERSION + 1}`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      })
    ).json()) as StaleRendersResponse;
    expect(upgradeCheck.currentRenderVersion).toBe(RENDER_VERSION + 1);
    expect(upgradeCheck.outdatedCount).toBe(2);
    expect(upgradeCheck.minCachedVersion).toBe(RENDER_VERSION);

    // Author cannot edit or view Admin's entry (403)
    const authorForbidden = await req(`/v1/admin/entries/${created.id}`, {
      headers: authorHeaders,
    });
    expect(authorForbidden.status).toBe(403);

    // Deleting entry cleans FTS5
    const delRes = await req(`/v1/admin/entries/${created.id}`, {
      method: "DELETE",
      headers: adminHeaders,
    });
    expect(delRes.status).toBe(200);
    const ftsAfterDel = sqlite.prepare("SELECT * FROM entries_fts").all();
    expect(ftsAfterDel).toHaveLength(0);
  });

  test("uploads image to R2 bucket, serves via /blob/* with nosniff, and deletes cleanly", async () => {
    const { env, meta, req, adminToken } = await setupEntriesEnv();
    const form = new FormData();
    form.append(
      "file",
      new File([new Uint8Array([137, 80, 78, 71])], "pic.png", { type: "image/png" }),
    );

    const uploadRes = await req("/v1/admin/media/upload", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
      body: form,
    });
    expect(uploadRes.status).toBe(201);
    const { item } = (await uploadRes.json()) as { item: MediaAssetDTO };
    expect(item.storageBackend).toBe("r2");
    expect(item.url.startsWith("/blob/uploads/")).toBe(true);

    const blobRes = await meta.fetch(new Request(`https://rin.example${item.url}`), env);
    expect(blobRes.status).toBe(200);
    expect(blobRes.headers.get("Content-Type")).toBe("image/png");
    expect(blobRes.headers.get("X-Content-Type-Options")).toBe("nosniff");

    const delRes = await req(`/v1/admin/media/${item.id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(delRes.status).toBe(200);
  });

  test("preserves translation sort_order across create/update and uses first translation as primary fallback", async () => {
    const { req, adminToken } = await setupEntriesEnv();
    const adminHeaders = {
      Authorization: `Bearer ${adminToken}`,
      "Content-Type": "application/json",
    };

    const createRes = await req("/v1/admin/entries", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        slug: "locale-order-test",
        type: "post",
        status: "published",
        translations: [
          { locale: "ja", title: "日本語タイトル", summary: "ja", contentMd: "ja body" },
          { locale: "en", title: "English Title", summary: "en", contentMd: "en body" },
        ],
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { id: number };

    const detail1 = (await (
      await req(`/v1/admin/entries/${created.id}`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      })
    ).json()) as AdminEntryDetailDTO;
    expect(detail1.translations.map((t) => t.locale)).toEqual(["ja", "en"]);

    // Public list for zh-CN (not present) should fall back to first translation (ja), not en
    const pubList = (await (await req("/v1/entries?locale=zh-CN")).json()) as {
      items: Array<{ slug: string; title: string; locale: string }>;
    };
    const pubHit = pubList.items.find((i) => i.slug === "locale-order-test");
    expect(pubHit?.locale).toBe("ja");
    expect(pubHit?.title).toBe("日本語タイトル");

    // Reorder to zh-CN first, then ja, then en
    const updateRes = await req(`/v1/admin/entries/${created.id}`, {
      method: "PUT",
      headers: adminHeaders,
      body: JSON.stringify({
        slug: "locale-order-test",
        type: "post",
        status: "published",
        translations: [
          { locale: "zh-CN", title: "中文主语言", summary: "zh", contentMd: "zh body" },
          { locale: "ja", title: "日本語タイトル", summary: "ja", contentMd: "ja body" },
          { locale: "en", title: "English Title", summary: "en", contentMd: "en body" },
        ],
      }),
    });
    expect(updateRes.status).toBe(200);

    const detail2 = (await (
      await req(`/v1/admin/entries/${created.id}`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      })
    ).json()) as AdminEntryDetailDTO;
    expect(detail2.translations.map((t) => t.locale)).toEqual(["zh-CN", "ja", "en"]);
  });

  test("computes accurate media referenceCount and cleans up only unused media in R2 and D1", async () => {
    const { req, env, adminToken } = await setupEntriesEnv();
    const uploadImage = async (filename: string, bytes: Uint8Array) => {
      const form = new FormData();
      form.append("file", new File([new Uint8Array(bytes)], filename, { type: "image/png" }));
      const res = await req("/v1/admin/media/upload", {
        method: "POST",
        headers: { Authorization: `Bearer ${adminToken}` },
        body: form,
      });
      expect(res.status).toBe(201);
      return (
        (await res.json()) as { item: { id: number; key: string; url: string; sizeBytes: number } }
      ).item;
    };

    const usedAsset = await uploadImage("used.png", new Uint8Array([1, 2, 3, 4]));
    const unusedAsset = await uploadImage("unused.png", new Uint8Array([5, 6, 7, 8, 9]));

    // Reference usedAsset in an entry body AND siteAvatar (2 distinct references)
    await req("/v1/admin/entries", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        slug: "media-ref-post",
        type: "post",
        status: "published",
        translations: [
          {
            locale: "zh-CN",
            title: "引用图片测试",
            summary: "",
            contentMd: `![used](${usedAsset.url})`,
          },
        ],
      }),
    });

    await req("/v1/admin/settings", {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ siteAvatar: usedAsset.url }),
    });

    const listRes = await req("/v1/admin/media", {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      items: Array<{ id: number; referenceCount?: number }>;
    };
    const usedItem = listBody.items.find((i) => i.id === usedAsset.id);
    const unusedItem = listBody.items.find((i) => i.id === unusedAsset.id);
    expect(usedItem?.referenceCount).toBe(2);
    expect(unusedItem?.referenceCount).toBe(0);

    const cleanupRes = await req("/v1/admin/media/cleanup-unused", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(cleanupRes.status).toBe(200);
    const cleanupBody = (await cleanupRes.json()) as {
      ok: boolean;
      deletedCount: number;
      deletedIds: number[];
      freedBytes: number;
    };
    expect(cleanupBody.ok).toBe(true);
    expect(cleanupBody.deletedCount).toBe(1);
    expect(cleanupBody.deletedIds).toEqual([unusedAsset.id]);
    expect(cleanupBody.freedBytes).toBe(unusedAsset.sizeBytes);

    // Unused object is removed from R2; used object remains intact
    expect((await env.MEDIA_BUCKET?.get(unusedAsset.key)) ?? null).toBeNull();
    expect(await env.MEDIA_BUCKET?.get(usedAsset.key)).not.toBeNull();

    // Second cleanup is a safe no-op
    const cleanup2Res = await req("/v1/admin/media/cleanup-unused", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const cleanup2Body = (await cleanup2Res.json()) as { deletedCount: number };
    expect(cleanup2Body.deletedCount).toBe(0);
  });

  test("pure-Chinese title defaults slug to numeric ID, supports Unicode custom slugs, and resolves by ID or slug", async () => {
    const { req, adminToken } = await setupEntriesEnv();

    // 1. Create with pure-Chinese title and empty slug -> defaults to String(id)
    const createRes = await req("/v1/admin/entries", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        slug: "",
        type: "post",
        status: "published",
        translations: [
          {
            locale: "zh-CN",
            title: "纯中文标题测试",
            summary: "",
            contentMd: "正文内容",
          },
        ],
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { id: number; slug: string };
    expect(created.slug).toBe(String(created.id));

    const byIdRes = await req(`/v1/entries/${created.id}`);
    expect(byIdRes.status).toBe(200);
    const byId = (await byIdRes.json()) as { id: number; slug: string; title: string };
    expect(byId.id).toBe(created.id);
    expect(byId.title).toBe("纯中文标题测试");

    // 2. Update with custom Chinese slug -> accessible by BOTH custom slug and numeric ID
    const updateCustomRes = await req(`/v1/admin/entries/${created.id}`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        slug: "关于博客改版",
        type: "post",
        status: "published",
        translations: [
          {
            locale: "zh-CN",
            title: "纯中文标题测试",
            summary: "",
            contentMd: "正文内容",
          },
        ],
      }),
    });
    expect(updateCustomRes.status).toBe(200);
    const updatedCustom = (await updateCustomRes.json()) as { id: number; slug: string };
    expect(updatedCustom.slug).toBe("关于博客改版");

    const byCustomSlugRes = await req(`/v1/entries/${encodeURIComponent("关于博客改版")}`);
    expect(byCustomSlugRes.status).toBe(200);
    const byIdAfterCustomRes = await req(`/v1/entries/${created.id}`);
    expect(byIdAfterCustomRes.status).toBe(200);

    // 3. Clear slug back to empty -> reverts to String(id)
    const revertRes = await req(`/v1/admin/entries/${created.id}`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        slug: "",
        type: "post",
        status: "published",
        translations: [
          {
            locale: "zh-CN",
            title: "纯中文标题测试",
            summary: "",
            contentMd: "正文内容",
          },
        ],
      }),
    });
    expect(revertRes.status).toBe(200);
    const reverted = (await revertRes.json()) as { id: number; slug: string };
    expect(reverted.slug).toBe(String(created.id));

    // 4. Invalid slug characters (spaces / slashes) still fail validation
    const invalidRes = await req(`/v1/admin/entries/${created.id}`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        slug: "bad/slug",
        type: "post",
        status: "published",
        translations: [
          {
            locale: "zh-CN",
            title: "纯中文标题测试",
            summary: "",
            contentMd: "正文内容",
          },
        ],
      }),
    });
    expect(invalidRes.status).toBe(400);
  });

  test("PUT skips recompiling unchanged translations and preserves renderedHtml", async () => {
    const { req, adminToken } = await setupEntriesEnv();
    const adminHeaders = {
      Authorization: `Bearer ${adminToken}`,
      "Content-Type": "application/json",
    };

    const createRes = await req("/v1/admin/entries", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        slug: "skip-unchanged-test",
        type: "post",
        status: "published",
        translations: [
          {
            locale: "zh-CN",
            title: "中文",
            summary: "s",
            contentMd: "unchanged md",
            renderedHtml: "<p data-custom='shiki'>edge html</p>",
            renderMode: "edge-fallback",
            renderVersion: RENDER_VERSION,
          },
          {
            locale: "en",
            title: "English",
            summary: "s",
            contentMd: "en md",
            renderedHtml: "<p>en edge html</p>",
            renderMode: "edge-fallback",
            renderVersion: RENDER_VERSION,
          },
        ],
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { id: number };

    // Update only coverImage, omitting renderedHtml (as MCP update_entry does with ?includeRenderedHtml=0)
    const updateRes = await req(`/v1/admin/entries/${created.id}`, {
      method: "PUT",
      headers: adminHeaders,
      body: JSON.stringify({
        slug: "skip-unchanged-test",
        type: "post",
        status: "published",
        coverImage: "/blob/uploads/new-cover.png",
        translations: [
          { locale: "zh-CN", title: "中文", summary: "s", contentMd: "unchanged md" },
          { locale: "en", title: "English", summary: "s", contentMd: "en md" },
        ],
      }),
    });
    expect(updateRes.status).toBe(200);

    const detail = (await (
      await req(`/v1/admin/entries/${created.id}`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      })
    ).json()) as AdminEntryDetailDTO;
    expect(detail.coverImage).toBe("/blob/uploads/new-cover.png");
    expect(detail.translations[0]?.renderedHtml).toContain("edge html");
    expect(detail.translations[0]?.renderMode).toBe("edge-fallback");
    expect(detail.translations[1]?.renderedHtml).toContain("en edge html");
    expect(detail.translations[1]?.renderMode).toBe("edge-fallback");
  });

  test("POST/PUT with TASK_QUEUE enqueues per-locale compilation and handleQueue compiles & bumps cacheEpoch", async () => {
    const sqlite = new Database(":memory:");
    for (const file of [
      "../../migrations/0000_init.sql",
      "../../migrations/0001_moment_translations.sql",
      "../../migrations/0002_entry_translation_order.sql",
      "../../migrations/0005_media_variants.sql",
    ]) {
      sqlite.exec(readFileSync(resolve(import.meta.dir, file), "utf8"));
    }
    const queuedMessages: Array<{ body: unknown; attempts: number; ack(): void; retry(): void }> =
      [];
    const env = {
      DB: createSqliteD1Mock(sqlite),
      MEDIA_BUCKET: createMockR2Bucket().bucket,
      JWT_SECRET: "entries-queue-test-secret",
      TASK_QUEUE: {
        async send(body: unknown) {
          queuedMessages.push({ body, attempts: 1, ack() {}, retry() {} });
        },
        async sendBatch(items: Array<{ body: unknown }>) {
          for (const it of items) {
            queuedMessages.push({ body: it.body, attempts: 1, ack() {}, retry() {} });
          }
        },
      },
    } as unknown as RinEnv;

    const app = createApiApp({ plugins: TEST_BUILTIN_PLUGINS });
    const req = async (path: string, init?: RequestInit) =>
      app.fetch(new Request(`https://rin.example${path}`, init), env);

    const setupRes = await req("/v1/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        siteName: "Rin Queue Test",
        defaultLocale: "zh-CN",
        username: "admin",
        password: "password123",
        mode: "token",
      }),
    });
    expect(setupRes.status).toBe(201);
    const { accessToken: token } = (await setupRes.json()) as AuthTokenResponse;
    const adminHeaders = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

    const createRes = await req("/v1/admin/entries", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        slug: "queued-entry",
        type: "post",
        status: "published",
        translations: [
          { locale: "zh-CN", title: "中文", summary: "s", contentMd: "# Hello Zh" },
          { locale: "en", title: "English", summary: "s", contentMd: "# Hello En" },
        ],
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { id: number };
    const compileMsgs = queuedMessages.filter(
      (m) => (m.body as { type?: string }).type === "entries:compile-translation",
    );
    expect(compileMsgs.length).toBe(2);
    expect(
      queuedMessages.some((m) => (m.body as { type?: string }).type === "notifications:dispatch"),
    ).toBe(true);

    const qRes = await handleQueue(
      { messages: queuedMessages } as unknown as MessageBatch<unknown>,
      env,
      {} as ExecutionContext,
      TEST_BUILTIN_PLUGINS,
    );
    expect(qRes.invalidated).toBe(true);

    const detail = (await (
      await req(`/v1/admin/entries/${created.id}`, {
        headers: { Authorization: `Bearer ${token}` },
      })
    ).json()) as AdminEntryDetailDTO;
    expect(detail.translations[0]?.renderedHtml).toContain("Hello Zh");
    expect(detail.translations[1]?.renderedHtml).toContain("Hello En");

    // Now update only 'en' via PUT: only 1 queue message should be enqueued
    queuedMessages.length = 0;
    const putRes = await req(`/v1/admin/entries/${created.id}`, {
      method: "PUT",
      headers: adminHeaders,
      body: JSON.stringify({
        slug: "queued-entry",
        type: "post",
        status: "published",
        translations: [
          { locale: "zh-CN", title: "中文", summary: "s", contentMd: "# Hello Zh" },
          { locale: "en", title: "English", summary: "s", contentMd: "# Updated En" },
        ],
      }),
    });
    expect(putRes.status).toBe(200);
    expect(queuedMessages.length).toBe(1);
    expect((queuedMessages[0]!.body as { data: { locale: string } }).data.locale).toBe("en");

    await handleQueue(
      { messages: queuedMessages } as unknown as MessageBatch<unknown>,
      env,
      {} as ExecutionContext,
      TEST_BUILTIN_PLUGINS,
    );
    const detailAfter = (await (
      await req(`/v1/admin/entries/${created.id}`, {
        headers: { Authorization: `Bearer ${token}` },
      })
    ).json()) as AdminEntryDetailDTO;
    expect(detailAfter.translations[0]?.renderedHtml).toContain("Hello Zh");
    expect(detailAfter.translations[1]?.renderedHtml).toContain("Updated En");
  });

  test("returns 503 queue.notConfigured when TASK_QUEUE is missing on entry write", async () => {
    const { api, env, adminToken } = await setupEntriesEnv();
    const noQueueEnv: RinEnv = { DB: env.DB, MEDIA_BUCKET: env.MEDIA_BUCKET };
    const res = await api.fetch(
      new Request("https://rin.example/v1/admin/entries", {
        method: "POST",
        headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          slug: "no-queue-entry",
          type: "post",
          status: "draft",
          translations: [{ locale: "en", title: "No Queue", summary: "s", contentMd: "body" }],
        }),
      }),
      noQueueEnv,
    );
    expect(res.status).toBe(503);
    const body = (await res.json()) as { error?: { code?: string; message?: string } };
    expect(body.error?.message).toBeDefined();
  });

  test("signed upload flow (presign -> signed-put -> complete), S3 presigned URL, and 512KB SVG limit", async () => {
    const { req, adminToken } = await setupEntriesEnv();
    const authHeaders = {
      Authorization: `Bearer ${adminToken}`,
      "Content-Type": "application/json",
    };

    // 1. Oversized SVG (> 512KB) rejected on presign
    const oversizedSvgRes = await req("/v1/admin/media/presign", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        filename: "huge.svg",
        contentType: "image/svg+xml",
        sizeBytes: 600 * 1024,
      }),
    });
    expect(oversizedSvgRes.status).toBe(400);

    // 2. Presign PNG upload
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
    const presignRes = await req("/v1/admin/media/presign", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        filename: "signed.png",
        contentType: "image/png",
        sizeBytes: pngBytes.byteLength,
        width: 100,
        height: 100,
      }),
    });
    expect(presignRes.status).toBe(200);
    const presign = (await presignRes.json()) as {
      mode: string;
      uploadUrl: string;
      headers: Record<string, string>;
      key: string;
      completeToken: string;
    };
    expect(presign.mode).toBe("worker-signed");
    expect(presign.uploadUrl).toContain("/v1/admin/media/signed-put/");

    // 3. PUT directly to signed-put URL (no Bearer header needed, token authenticates)
    const uploadPath = new URL(presign.uploadUrl, "https://rin.example").pathname.replace(
      /^\/api/,
      "",
    );
    const putRes = await req(uploadPath, {
      method: "PUT",
      headers: presign.headers,
      body: pngBytes,
    });
    expect(putRes.status).toBe(200);

    // 4. Complete upload -> persists media_assets record
    const completeRes = await req("/v1/admin/media/complete", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ completeToken: presign.completeToken }),
    });
    expect(completeRes.status).toBe(201);
    const completed = (await completeRes.json()) as { item: MediaAssetDTO };
    expect(completed.item.key).toBe(presign.key);

    // 5. Verify S3 SigV4 presigned PUT URL format
    const s3Presigned = await createPresignedS3PutUrl(
      {
        s3Endpoint: "https://s3.example.com",
        s3Bucket: "my-media",
        s3Region: "auto",
        s3AccessHost: "",
        s3AccessKeyId: "AKIAIOSFODNN7EXAMPLE",
        s3SecretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
        s3ForcePathStyle: true,
      },
      "uploads/2026/test.png",
      "image/png",
      600,
    );
    const parsedUrl = new URL(s3Presigned.uploadUrl);
    expect(parsedUrl.searchParams.get("X-Amz-Algorithm")).toBe("AWS4-HMAC-SHA256");
    expect(parsedUrl.searchParams.get("X-Amz-Expires")).toBe("600");
    expect(parsedUrl.searchParams.get("X-Amz-Signature")).toMatch(/^[0-9a-f]{64}$/);
  });
});
