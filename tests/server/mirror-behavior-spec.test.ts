import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import type { AuthTokenResponse } from "@openrin/contracts";
import { BUNDLED_MIGRATIONS } from "@openrin/db/migrations";
import { RENDER_VERSION } from "@openrin/markdown/text";
import rendererJsxSsrPlugin from "@openrin/plugin-renderer-jsx/ssr";
import type { RinEnv } from "@openrin/server";
import { resetProvenanceRegistry } from "@openrin/server/input-provenance";
import * as webHost from "@openrin/web-host";
import { createWorkerHandler, type RegisteredSsrPluginEntry } from "@openrin/web-host";
import { BUNDLED_PLUGIN_MIGRATIONS } from "../../.rin/generated/plugin-migrations.ts";
import { hooks as blogWorkerHooks } from "../../packages/preset-blog/src/worker-hooks.ts";
import themeClassic from "../../packages/theme-classic/src/index.ts";
import aiSummarySsrPlugin from "../../plugins/ai-summary/src/ssr.tsx";
import analyticsSsrPlugin from "../../plugins/analytics/src/ssr.tsx";
import analyticsInsightsSsrPlugin from "../../plugins/analytics-insights/src/ssr.tsx";
import categoriesSsrPlugin from "../../plugins/categories/src/ssr.tsx";
import commentsSsrPlugin from "../../plugins/comments/src/ssr.tsx";
import entriesSsrPlugin from "../../plugins/entries/src/ssr.tsx";
import { checkAllFriendsHealth } from "../../plugins/friends/src/server/friends-health.ts";
import friendsSsrPlugin from "../../plugins/friends/src/ssr.tsx";
import mediaSsrPlugin from "../../plugins/media/src/ssr.tsx";
import momentsSsrPlugin from "../../plugins/moments/src/ssr.tsx";
import searchSsrPlugin from "../../plugins/search/src/ssr.tsx";
import tagsSsrPlugin from "../../plugins/tags/src/ssr.tsx";
import { createSqliteD1Mock } from "./d1-mock.ts";
import { createMockTaskQueue, TEST_BUILTIN_PLUGINS } from "./test-plugins.ts";

const ORIGIN = "https://blog.example.com";
const NOW = "2026-12-23T08:00:00.000Z";
const MAX_QUEUE_ROUNDS = 25;

// Minimal valid 1x1 transparent PNG bytes.
const TINY_PNG = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
    "base64",
  ),
);

const SSR_PLUGIN_ENTRIES: RegisteredSsrPluginEntry[] = [
  { id: "renderer-jsx", defaultEnabled: true, load: () => rendererJsxSsrPlugin as never },
  { id: "entries", defaultEnabled: true, load: () => entriesSsrPlugin as never },
  { id: "tags", defaultEnabled: true, load: () => tagsSsrPlugin as never },
  { id: "categories", defaultEnabled: true, load: () => categoriesSsrPlugin as never },
  { id: "friends", defaultEnabled: true, load: () => friendsSsrPlugin as never },
  { id: "comments", defaultEnabled: true, load: () => commentsSsrPlugin as never },
  { id: "moments", defaultEnabled: true, load: () => momentsSsrPlugin as never },
  { id: "media", defaultEnabled: true, load: () => mediaSsrPlugin as never },
  { id: "analytics", defaultEnabled: true, load: () => analyticsSsrPlugin as never },
  {
    id: "analytics-insights",
    defaultEnabled: true,
    load: () => analyticsInsightsSsrPlugin as never,
  },
  { id: "search", defaultEnabled: true, load: () => searchSsrPlugin as never },
  { id: "ai-summary", defaultEnabled: true, load: () => aiSummarySsrPlugin as never },
];

function createObservedR2() {
  const store = new Map<string, Uint8Array>();
  const putKeys: string[] = [];
  const deletedKeys: string[] = [];
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();

  const toBytes = async (value: unknown): Promise<Uint8Array> => {
    if (typeof value === "string") return encoder.encode(value);
    if (value instanceof Uint8Array) return value.slice();
    if (value instanceof ArrayBuffer) return new Uint8Array(value.slice(0));
    if (ArrayBuffer.isView(value)) {
      return new Uint8Array(
        value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength),
      );
    }
    if (value instanceof ReadableStream) {
      return new Uint8Array(await new Response(value).arrayBuffer());
    }
    return encoder.encode(String(value ?? ""));
  };

  const makeObjectBody = (key: string, bytes: Uint8Array) =>
    ({
      key,
      size: bytes.byteLength,
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(bytes.slice());
          controller.close();
        },
      }),
      text: async () => decoder.decode(bytes),
      json: async () => JSON.parse(decoder.decode(bytes)),
      arrayBuffer: async () => bytes.slice().buffer,
    }) as unknown as R2ObjectBody;

  const bucket = {
    async get(key: string) {
      const bytes = store.get(key);
      return bytes ? makeObjectBody(key, bytes) : null;
    },
    async head(key: string) {
      const bytes = store.get(key);
      return bytes ? ({ key, size: bytes.byteLength } as unknown as R2Object) : null;
    },
    async put(key: string, value: unknown) {
      const bytes = await toBytes(value);
      store.set(key, bytes);
      putKeys.push(key);
      return { key, size: bytes.byteLength } as unknown as R2Object;
    },
    async delete(keys: string | string[]) {
      for (const k of Array.isArray(keys) ? keys : [keys]) {
        store.delete(k);
        deletedKeys.push(k);
      }
    },
    async list(opts?: { prefix?: string; limit?: number; cursor?: string }) {
      const prefix = opts?.prefix ?? "";
      const keys = [...store.keys()].filter((k) => k.startsWith(prefix)).sort();
      return {
        objects: keys.map((key) => ({ key, size: store.get(key)!.byteLength })),
        truncated: false,
      } as unknown as R2Objects;
    },
  } as unknown as R2Bucket;

  const pathToKey = (pathname: string) => {
    const clean = pathname.split("?")[0]!.replace(/^\/+/, "").replace(/\/+$/, "");
    if (!clean) return "index.html";
    if (/\.(xml|json|txt|xsl)$/i.test(clean)) return clean;
    return `${clean}/index.html`;
  };

  return {
    store,
    putKeys,
    deletedKeys,
    bucket,
    clearEvents() {
      putKeys.length = 0;
      deletedKeys.length = 0;
    },
    hasPath(pathname: string) {
      return store.has(pathToKey(pathname));
    },
    getHtml(pathname: string) {
      const bytes = store.get(pathToKey(pathname));
      return bytes ? decoder.decode(bytes) : null;
    },
  };
}

function basePostAPayload(overrides: Record<string, unknown> = {}) {
  return {
    slug: "post-a",
    type: "post",
    status: "published",
    pinned: false,
    listed: true,
    allowRawHtml: false,
    coverImage: `${ORIGIN}/blob/media/post-a-cover.png`,
    publishedAt: "2026-12-20T08:00:00.000Z",
    tagSlugs: ["tech"],
    categoryId: 1,
    translations: [
      {
        locale: "zh-CN",
        title: "Post A",
        summary: "Summary A",
        contentMd: "Body A",
      },
    ],
    ...overrides,
  };
}

let activeSpies: Array<{ mockRestore: () => void }> = [];

async function setupBlogHarness() {
  resetProvenanceRegistry();
  const sqlite = new Database(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  for (const mig of [...BUNDLED_MIGRATIONS, ...BUNDLED_PLUGIN_MIGRATIONS]) {
    sqlite.exec(mig.sql);
  }
  const db = createSqliteD1Mock(sqlite);
  const r2 = createObservedR2();
  const mediaR2 = createObservedR2();
  const queue = createMockTaskQueue();
  const env: RinEnv = {
    DB: db,
    MEDIA_BUCKET: mediaR2.bucket,
    SITE_BUCKET: r2.bucket,
    SITE_ORIGIN: ORIGIN,
    TASK_QUEUE: queue.binding,
  };

  const renderedPaths: string[] = [];
  const origHandleSsr = webHost.handleSsrRequest;
  const origHandleMeta = webHost.handleMetaRequest;
  const ssrSpy = spyOn(webHost, "handleSsrRequest").mockImplementation(async (...args) => {
    const req = args[0] as Request;
    renderedPaths.push(new URL(req.url).pathname);
    return origHandleSsr(...args);
  });
  const metaSpy = spyOn(webHost, "handleMetaRequest").mockImplementation(async (...args) => {
    const req = args[0] as Request;
    renderedPaths.push(new URL(req.url).pathname);
    return origHandleMeta(...args);
  });
  activeSpies.push(ssrSpy, metaSpy);

  const worker = createWorkerHandler({
    themes: [themeClassic],
    serverPlugins: TEST_BUILTIN_PLUGINS,
    ssrPlugins: SSR_PLUGIN_ENTRIES,
    featureManifests: TEST_BUILTIN_PLUGINS.map((e) => e.manifest),
    forcedModuleIds: [],
    aotDispatch: undefined,
    hasAdmin: false,
    hooks: blogWorkerHooks,
  });

  const execCtx = {
    waitUntil(p: Promise<unknown>) {
      void p;
    },
    passThroughOnException() {},
  } as unknown as ExecutionContext;

  const drainQueue = async () => {
    for (let round = 0; round < MAX_QUEUE_ROUNDS && queue.messages.length > 0; round += 1) {
      const batch = queue.messages.splice(0, queue.messages.length);
      await worker.queue(
        { messages: batch, queue: "task-queue" } as unknown as MessageBatch<unknown>,
        env,
        execCtx,
      );
    }
    if (queue.messages.length > 0) {
      throw new Error(`Queue did not drain after ${MAX_QUEUE_ROUNDS} rounds`);
    }
  };

  // 1. Bootstrap admin account via real setup endpoint
  const setupRes = await worker.fetch(
    new Request(`${ORIGIN}/api/v1/setup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        siteName: "Rin Spec Blog",
        siteDescription: "Implementation-agnostic mirror spec",
        defaultLocale: "zh-CN",
        username: "admin",
        password: "password123",
        mode: "token",
      }),
    }),
    env,
    execCtx,
  );
  expect(setupRes.status).toBe(201);
  const { accessToken } = (await setupRes.json()) as AuthTokenResponse;
  const authHeader = `Bearer ${accessToken}`;

  // 2. Enable optional categories module
  const enableCatRes = await worker.fetch(
    new Request(`${ORIGIN}/api/v1/admin/modules`, {
      method: "PATCH",
      headers: { Authorization: authHeader, "Content-Type": "application/json" },
      body: JSON.stringify({ modules: { categories: true } }),
    }),
    env,
    execCtx,
  );
  expect(enableCatRes.ok).toBe(true);
  await drainQueue();

  // 3. Seed realistic multi-entity blog data
  const commentsCfg = JSON.stringify({
    requireApproval: false,
    notifyOnReply: true,
    notifyOnApproval: true,
    cooldownSeconds: 20,
    gravatarEnabled: true,
    gravatarBaseUrl: "https://www.gravatar.com/avatar/",
    imagesEnabled: false,
    imageMaxCount: 2,
    imageMaxSizeKb: 200,
    imagesRequireApproval: true,
  });
  sqlite.exec(`
    INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES
      ('comments.config', '${commentsCfg}', 0, '${NOW}')
    ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json;
    INSERT INTO categories (id, slug, name, description, sort_order, created_at, updated_at) VALUES
      (1, 'notes', 'Notes', 'Notes desc', 0, '${NOW}', '${NOW}'),
      (2, 'diary', 'Diary', 'Diary desc', 1, '${NOW}', '${NOW}');
    INSERT INTO tags (id, slug, name, created_at) VALUES
      (1, 'tech', 'Tech', '${NOW}'),
      (2, 'life', 'Life', '${NOW}');
    INSERT INTO media_assets (id, key, url, mime_type, size_bytes, width, height, storage_backend, uploader_id, blurhash, created_at) VALUES
      (1, 'media/post-a-cover.png', '${ORIGIN}/blob/media/post-a-cover.png', 'image/png', ${TINY_PNG.byteLength}, 1, 1, 'r2', 1, '', '${NOW}');
    INSERT INTO entries (id, slug, type, status, author_id, pinned, listed, allow_raw_html, category_id, cover_image, published_at, created_at, updated_at) VALUES
      (1, 'post-a', 'post', 'published', 1, 0, 1, 0, 1, '${ORIGIN}/blob/media/post-a-cover.png', '2026-12-20T08:00:00.000Z', '${NOW}', '${NOW}'),
      (2, 'post-b', 'post', 'published', 1, 0, 1, 0, 2, 'https://media.example.com/b.png', '2026-12-19T08:00:00.000Z', '${NOW}', '${NOW}'),
      (3, 'post-c', 'post', 'published', 1, 0, 1, 0, 1, 'https://media.example.com/c.png', '2026-12-18T08:00:00.000Z', '${NOW}', '${NOW}');
    INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, toc_json, features_json, render_version, render_mode, plain_text, sort_order, updated_at) VALUES
      (1, 'zh-CN', 'Post A', 'Summary A', 'Body A', '<p>Body A</p>', '[]', '{}', ${RENDER_VERSION}, 'edge-fallback', 'Body A', 0, '${NOW}'),
      (2, 'zh-CN', 'Post B', 'Summary B', 'Body B', '<p>Body B</p>', '[]', '{}', ${RENDER_VERSION}, 'edge-fallback', 'Body B', 0, '${NOW}'),
      (3, 'zh-CN', 'Post C', 'Summary C', 'Body C', '<p>Body C</p>', '[]', '{}', ${RENDER_VERSION}, 'edge-fallback', 'Body C', 0, '${NOW}');
    INSERT INTO entry_tags (entry_id, tag_id, created_at) VALUES
      (1, 1, '${NOW}'),
      (2, 2, '${NOW}'),
      (3, 1, '${NOW}');
    INSERT INTO friends (id, name, description, avatar_url, site_url, rss_url, status, health_status, last_checked_at, sort_order, created_at, updated_at) VALUES
      (1, 'Friend One', 'Desc 1', 'https://media.example.com/f1.png', 'https://friend1.example.com/', NULL, 'approved', 'healthy', '${NOW}', 0, '${NOW}', '${NOW}'),
      (2, 'Friend Two', 'Desc 2', 'https://media.example.com/f2.png', 'https://friend2.example.com/', NULL, 'approved', 'healthy', '${NOW}', 1, '${NOW}', '${NOW}');
    INSERT INTO comments (id, entry_id, parent_id, guest_name, guest_email, content, status, created_at, updated_at) VALUES
      (1, 1, NULL, 'Alice', 'alice@example.com', 'Parent comment on A', 'approved', '2026-12-20T09:00:00.000Z', '${NOW}'),
      (2, 1, 1, 'Bob', 'bob@example.com', 'Child reply on A', 'approved', '2026-12-20T09:05:00.000Z', '${NOW}');
  `);
  await mediaR2.bucket.put("media/post-a-cover.png", TINY_PNG);

  const insertMoment = sqlite.prepare(
    "INSERT INTO moments (author_id, content_md, rendered_html, media_json, translations_json, created_at, updated_at) VALUES (1, ?, ?, '[]', '{}', ?, ?)",
  );
  for (let i = 1; i <= 19; i += 1) {
    const ts = `2026-12-${String(i).padStart(2, "0")}T10:00:00.000Z`;
    insertMoment.run(`Moment ${i}`, `<p>Moment ${i}</p>`, ts, ts);
  }

  // 4. Perform initial full mirror sync so R2 holds the complete real mirrored site
  const initSyncRes = await worker.fetch(
    new Request(`${ORIGIN}/api/v1/admin/mirror/sync`, {
      method: "POST",
      headers: { Authorization: authHeader },
    }),
    env,
    execCtx,
  );
  expect([200, 202]).toContain(initSyncRes.status);
  await drainQueue();

  expect(r2.hasPath("/")).toBe(true);
  expect(r2.hasPath("/post/post-a")).toBe(true);
  expect(r2.hasPath("/post/post-b")).toBe(true);
  expect(r2.hasPath("/post/post-c")).toBe(true);
  expect(r2.hasPath("/tags/tech")).toBe(true);
  expect(r2.hasPath("/tags/life")).toBe(true);
  expect(r2.hasPath("/categories/notes")).toBe(true);
  expect(r2.hasPath("/categories/diary")).toBe(true);
  expect(r2.hasPath("/friends")).toBe(true);
  expect(r2.hasPath("/moments")).toBe(true);
  expect(r2.hasPath("/moments/page/2")).toBe(false);

  const clearObservations = () => {
    renderedPaths.length = 0;
    r2.clearEvents();
  };

  const runMutation = async (
    apiPath: string,
    init: RequestInit & { expectedStatus?: number; unauth?: boolean },
    options?: { unindexed?: boolean },
  ) => {
    const { expectedStatus, unauth, ...fetchInit } = init;
    clearObservations();
    const depsKey = "_rin_mirror_deps.json";
    const savedDeps = options?.unindexed ? r2.store.get(depsKey) : undefined;
    if (options?.unindexed) r2.store.delete(depsKey);

    try {
      const headers = new Headers(fetchInit.headers);
      if (!unauth && !headers.has("Authorization")) {
        headers.set("Authorization", authHeader);
      }
      if (fetchInit.body && !(fetchInit.body instanceof FormData) && !headers.has("Content-Type")) {
        headers.set("Content-Type", "application/json");
      }
      const res = await worker.fetch(
        new Request(`${ORIGIN}${apiPath}`, { ...fetchInit, headers }),
        env,
        execCtx,
      );
      if (expectedStatus !== undefined) {
        expect(res.status).toBe(expectedStatus);
      } else {
        expect(res.ok).toBe(true);
      }
      await drainQueue();
      return {
        res,
        renderedPaths: [...new Set(renderedPaths)].sort(),
        putKeys: [...r2.putKeys],
        deletedKeys: [...r2.deletedKeys],
        hasPath: r2.hasPath,
        getHtml: r2.getHtml,
      };
    } finally {
      if (options?.unindexed && savedDeps !== undefined) {
        r2.store.set(depsKey, savedDeps);
      }
    }
  };

  return {
    sqlite,
    db,
    r2,
    env,
    worker,
    execCtx,
    authHeader,
    renderedPaths,
    clearObservations,
    drainQueue,
    runMutation,
  };
}

describe("mirror behavior spec (implementation-agnostic black-box)", () => {
  beforeEach(() => {
    resetProvenanceRegistry();
  });

  afterEach(() => {
    for (const spy of activeSpies) spy.mockRestore();
    activeSpies = [];
  });

  test("1. edit content_md only updates post-a without rendering unrelated pages or home", async () => {
    const { runMutation } = await setupBlogHarness();
    const out = await runMutation("/api/v1/admin/entries/1", {
      method: "PUT",
      body: JSON.stringify(
        basePostAPayload({
          coverImage: `${ORIGIN}/blob/media/post-a-cover.png`,
          translations: [
            { locale: "zh-CN", title: "Post A", summary: "Summary A", contentMd: "Updated Body A" },
          ],
        }),
      ),
    });
    expect(out.getHtml("/post/post-a")).toContain("Updated Body A");
    for (const untouched of [
      "/",
      "/post/post-b",
      "/post/post-c",
      "/friends",
      "/moments",
      "/tags/life",
      "/categories/diary",
    ]) {
      expect(out.renderedPaths).not.toContain(untouched);
    }
  });

  test("2. edit coverImage only refreshes post-a and home without rendering unrelated pages", async () => {
    const { runMutation } = await setupBlogHarness();
    const newCover = "https://media.example.com/a-v2.png";
    const out = await runMutation("/api/v1/admin/entries/1", {
      method: "PUT",
      body: JSON.stringify(basePostAPayload({ coverImage: newCover })),
    });
    expect(out.getHtml("/post/post-a")).toContain(newCover);
    expect(out.getHtml("/")).toContain(newCover);
    for (const untouched of [
      "/post/post-b",
      "/post/post-c",
      "/friends",
      "/moments",
      "/tags/life",
      "/categories/diary",
    ]) {
      expect(out.renderedPaths).not.toContain(untouched);
    }
  });

  test("3. edit title & summary updates post-a and home without rendering unrelated pages", async () => {
    const { runMutation } = await setupBlogHarness();
    const out = await runMutation("/api/v1/admin/entries/1", {
      method: "PUT",
      body: JSON.stringify(
        basePostAPayload({
          coverImage: `${ORIGIN}/blob/media/post-a-cover.png`,
          translations: [
            {
              locale: "zh-CN",
              title: "Post A Renamed Title",
              summary: "New Sum A",
              contentMd: "Body A",
            },
          ],
        }),
      ),
    });
    expect(out.getHtml("/post/post-a")).toContain("Post A Renamed Title");
    expect(out.getHtml("/")).toContain("Post A Renamed Title");
    for (const untouched of ["/post/post-b", "/post/post-c", "/friends", "/moments"]) {
      expect(out.renderedPaths).not.toContain(untouched);
    }
  });

  test("4. adding a new translation locale does not render unrelated pages", async () => {
    const { runMutation } = await setupBlogHarness();
    const out = await runMutation("/api/v1/admin/entries/1", {
      method: "PUT",
      body: JSON.stringify(
        basePostAPayload({
          coverImage: `${ORIGIN}/blob/media/post-a-cover.png`,
          translations: [
            { locale: "zh-CN", title: "Post A", summary: "Summary A", contentMd: "Body A" },
            {
              locale: "en",
              title: "Post A English",
              summary: "English Sum",
              contentMd: "English Body",
            },
          ],
        }),
      ),
    });
    for (const untouched of ["/post/post-b", "/post/post-c", "/friends", "/moments"]) {
      expect(out.renderedPaths).not.toContain(untouched);
    }
  });

  test("5. toggling allowRawHtml / passwordHint refreshes post-a only (not home or unrelated pages)", async () => {
    const { runMutation } = await setupBlogHarness();
    const out = await runMutation("/api/v1/admin/entries/1", {
      method: "PUT",
      body: JSON.stringify(
        basePostAPayload({
          coverImage: `${ORIGIN}/blob/media/post-a-cover.png`,
          allowRawHtml: true,
          passwordHint: "hint-only",
        }),
      ),
    });
    expect(out.renderedPaths).toContain("/post/post-a");
    for (const untouched of ["/", "/post/post-b", "/post/post-c", "/friends", "/moments"]) {
      expect(out.renderedPaths).not.toContain(untouched);
    }
  });

  test("6. quick-toggle pinned refreshes home and post-a; repeating same pin renders 0 pages", async () => {
    const { runMutation } = await setupBlogHarness();
    const pinned = await runMutation("/api/v1/admin/entries/1", {
      method: "PATCH",
      body: JSON.stringify({ pinned: true }),
    });
    expect(pinned.renderedPaths).toContain("/");
    expect(pinned.renderedPaths).toContain("/post/post-a");
    for (const untouched of ["/post/post-b", "/post/post-c", "/friends", "/moments"]) {
      expect(pinned.renderedPaths).not.toContain(untouched);
    }

    const noop = await runMutation("/api/v1/admin/entries/1", {
      method: "PATCH",
      body: JSON.stringify({ pinned: true }),
    });
    expect(noop.renderedPaths).toEqual([]);
  });

  test("7. publishing a brand-new post writes new URL and updates listings without full rebuild", async () => {
    const { runMutation } = await setupBlogHarness();
    const out = await runMutation("/api/v1/admin/entries", {
      method: "POST",
      expectedStatus: 201,
      body: JSON.stringify({
        slug: "post-new",
        type: "post",
        status: "published",
        pinned: false,
        listed: true,
        tagSlugs: ["tech"],
        categoryId: 1,
        translations: [
          {
            locale: "zh-CN",
            title: "Post New",
            summary: "Fresh post",
            contentMd: "Hello new post",
          },
        ],
      }),
    });
    expect(out.hasPath("/post/post-new")).toBe(true);
    expect(out.getHtml("/post/post-new")).toContain("Hello new post");
    expect(out.getHtml("/")).toContain("Post New");
    expect(out.getHtml("/tags/tech")).toContain("Post New");
    expect(out.getHtml("/categories/notes")).toContain("Post New");
    for (const untouched of [
      "/post/post-b",
      "/post/post-c",
      "/tags/life",
      "/categories/diary",
      "/friends",
      "/moments",
    ]) {
      expect(out.renderedPaths).not.toContain(untouched);
    }
  });

  test("8. renaming a published post slug creates new URL, deletes old URL, and skips unrelated pages", async () => {
    const { runMutation } = await setupBlogHarness();
    const out = await runMutation("/api/v1/admin/entries/1", {
      method: "PUT",
      body: JSON.stringify(
        basePostAPayload({
          slug: "post-a-renamed",
          coverImage: `${ORIGIN}/blob/media/post-a-cover.png`,
        }),
      ),
    });
    expect(out.hasPath("/post/post-a-renamed")).toBe(true);
    expect(out.hasPath("/post/post-a")).toBe(false);
    expect(out.getHtml("/")).toContain("post-a-renamed");
    for (const untouched of ["/post/post-b", "/post/post-c", "/friends", "/moments"]) {
      expect(out.renderedPaths).not.toContain(untouched);
    }
  });

  test("9. unlisting a published post removes it from home while keeping detail page and skipping unrelated pages", async () => {
    const { runMutation } = await setupBlogHarness();
    const out = await runMutation("/api/v1/admin/entries/1", {
      method: "PATCH",
      body: JSON.stringify({ listed: false }),
    });
    expect(out.hasPath("/post/post-a")).toBe(true);
    expect(out.getHtml("/")).not.toContain("Post A");
    for (const untouched of ["/post/post-b", "/post/post-c", "/friends", "/moments"]) {
      expect(out.renderedPaths).not.toContain(untouched);
    }
  });

  test("10. changing tagSlugs and categoryId updates old/new archives and new tag page without full rebuild", async () => {
    const { runMutation } = await setupBlogHarness();
    const out = await runMutation("/api/v1/admin/entries/1", {
      method: "PUT",
      body: JSON.stringify(
        basePostAPayload({
          coverImage: `${ORIGIN}/blob/media/post-a-cover.png`,
          tagSlugs: ["life", "brand-new-tag"],
          categoryId: 2,
        }),
      ),
    });
    expect(out.hasPath("/tags/brand-new-tag")).toBe(true);
    expect(out.getHtml("/tags/life")).toContain("Post A");
    expect(out.getHtml("/categories/diary")).toContain("Post A");
    expect(out.getHtml("/tags/tech")).not.toContain("Post A");
    expect(out.getHtml("/categories/notes")).not.toContain("Post A");
    for (const untouched of ["/post/post-b", "/post/post-c", "/friends", "/moments"]) {
      expect(out.renderedPaths).not.toContain(untouched);
    }
  });

  test("11. deleting a published post removes it from R2 and listings without rendering unrelated pages", async () => {
    const { runMutation } = await setupBlogHarness();
    const out = await runMutation("/api/v1/admin/entries/3", { method: "DELETE" });
    expect(out.hasPath("/post/post-c")).toBe(false);
    expect(out.getHtml("/")).not.toContain("Post C");
    for (const untouched of ["/post/post-a", "/post/post-b", "/friends", "/moments"]) {
      expect(out.renderedPaths).not.toContain(untouched);
    }
  });

  test("12. complete draft lifecycle renders 0 pages on every step", async () => {
    const { runMutation } = await setupBlogHarness();

    // Auto-slug draft
    const autoDraft = await runMutation("/api/v1/admin/entries", {
      method: "POST",
      expectedStatus: 201,
      body: JSON.stringify({
        slug: "",
        type: "post",
        status: "draft",
        pinned: false,
        listed: true,
        tagSlugs: [],
        translations: [{ locale: "zh-CN", title: "Auto Draft", summary: "S", contentMd: "WIP" }],
      }),
    });
    expect(autoDraft.renderedPaths).toEqual([]);
    const autoId = ((await autoDraft.res.json()) as { id: number }).id;

    // Explicit-slug draft with tags & category
    const taggedDraft = await runMutation("/api/v1/admin/entries", {
      method: "POST",
      expectedStatus: 201,
      body: JSON.stringify({
        slug: "tagged-draft",
        type: "post",
        status: "draft",
        pinned: false,
        listed: true,
        tagSlugs: ["tech", "draft-only-tag"],
        categoryId: 1,
        translations: [{ locale: "zh-CN", title: "Tagged Draft", summary: "S", contentMd: "WIP" }],
      }),
    });
    expect(taggedDraft.renderedPaths).toEqual([]);
    const taggedId = ((await taggedDraft.res.json()) as { id: number }).id;

    // Edit draft title/body/slug/listed/category/tags
    const edited = await runMutation(`/api/v1/admin/entries/${taggedId}`, {
      method: "PUT",
      body: JSON.stringify({
        slug: "tagged-draft-renamed",
        type: "post",
        status: "draft",
        pinned: false,
        listed: false,
        tagSlugs: ["life"],
        categoryId: 2,
        translations: [
          { locale: "zh-CN", title: "Edited Draft", summary: "S2", contentMd: "WIP2" },
        ],
      }),
    });
    expect(edited.renderedPaths).toEqual([]);

    // Quick-pin & bulk-pin draft
    const quickPin = await runMutation(`/api/v1/admin/entries/${autoId}`, {
      method: "PATCH",
      body: JSON.stringify({ pinned: true }),
    });
    expect(quickPin.renderedPaths).toEqual([]);

    const bulkPin = await runMutation("/api/v1/admin/entries/batch", {
      method: "POST",
      body: JSON.stringify({ ids: [taggedId], action: "pin" }),
    });
    expect(bulkPin.renderedPaths).toEqual([]);

    // Single delete & bulk delete drafts
    const singleDel = await runMutation(`/api/v1/admin/entries/${autoId}`, { method: "DELETE" });
    expect(singleDel.renderedPaths).toEqual([]);

    const bulkDel = await runMutation("/api/v1/admin/entries/batch", {
      method: "POST",
      body: JSON.stringify({ ids: [taggedId], action: "delete" }),
    });
    expect(bulkDel.renderedPaths).toEqual([]);
  });

  test("13. moments lifecycle handles pagination boundaries cleanly without rendering unrelated pages", async () => {
    const { runMutation } = await setupBlogHarness();

    // 20th moment: stays on single page
    const m20 = await runMutation("/api/v1/moments", {
      method: "POST",
      expectedStatus: 201,
      body: JSON.stringify({ contentMd: "Moment 20 live" }),
    });
    expect(m20.getHtml("/moments")).toContain("Moment 20 live");
    expect(m20.hasPath("/moments/page/2")).toBe(false);
    for (const untouched of ["/", "/post/post-a", "/post/post-b", "/friends", "/tags/tech"]) {
      expect(m20.renderedPaths).not.toContain(untouched);
    }

    // 21st moment: crosses 20/page boundary -> creates /moments/page/2
    const m21 = await runMutation("/api/v1/moments", {
      method: "POST",
      expectedStatus: 201,
      body: JSON.stringify({ contentMd: "Moment 21 boundary" }),
    });
    const m21Id = ((await m21.res.json()) as { moment: { id: number } }).moment.id;
    expect(m21.getHtml("/moments")).toContain("Moment 21 boundary");
    expect(m21.hasPath("/moments/page/2")).toBe(true);
    for (const untouched of ["/", "/post/post-a", "/post/post-b", "/friends", "/tags/tech"]) {
      expect(m21.renderedPaths).not.toContain(untouched);
    }

    // Edit 21st moment
    const edited = await runMutation(`/api/v1/moments/${m21Id}`, {
      method: "PATCH",
      body: JSON.stringify({ contentMd: "Moment 21 edited" }),
    });
    expect(edited.getHtml("/moments")).toContain("Moment 21 edited");
    for (const untouched of ["/", "/post/post-a", "/post/post-b", "/friends"]) {
      expect(edited.renderedPaths).not.toContain(untouched);
    }

    // Delete 21st moment: 21 -> 20 -> removes /moments/page/2
    const deleted = await runMutation(`/api/v1/moments/${m21Id}`, { method: "DELETE" });
    expect(deleted.hasPath("/moments/page/2")).toBe(false);
    expect(deleted.getHtml("/moments")).not.toContain("Moment 21 edited");
    for (const untouched of ["/", "/post/post-a", "/post/post-b", "/friends"]) {
      expect(deleted.renderedPaths).not.toContain(untouched);
    }
  });

  test("14. friends lifecycle isolates pending/unchanged ops to 0 renders and approved ops to /friends", async () => {
    const { db, runMutation, renderedPaths, clearObservations, drainQueue } =
      await setupBlogHarness();

    // Guest submit pending friend
    const applied = await runMutation("/api/v1/friends/apply", {
      method: "POST",
      unauth: true,
      expectedStatus: 201,
      body: JSON.stringify({
        name: "Pending Friend",
        description: "Waiting",
        siteUrl: "https://pending.example.com",
        avatarUrl: "https://media.example.com/pf.png",
        rssUrl: null,
        turnstileToken: "",
      }),
    });
    expect(applied.renderedPaths).toEqual([]);
    const pendingId = ((await applied.res.json()) as { friend: { id: number } }).friend.id;

    // Edit & reject & delete pending friend -> 0 renders
    expect(
      (
        await runMutation(`/api/v1/admin/friends/${pendingId}`, {
          method: "PATCH",
          body: JSON.stringify({ description: "Still pending" }),
        })
      ).renderedPaths,
    ).toEqual([]);
    expect(
      (
        await runMutation(`/api/v1/admin/friends/${pendingId}`, {
          method: "PATCH",
          body: JSON.stringify({ status: "rejected" }),
        })
      ).renderedPaths,
    ).toEqual([]);
    expect(
      (await runMutation(`/api/v1/admin/friends/${pendingId}`, { method: "DELETE" })).renderedPaths,
    ).toEqual([]);

    // Re-apply and approve -> ONLY /friends
    const applied2 = await runMutation("/api/v1/friends/apply", {
      method: "POST",
      unauth: true,
      expectedStatus: 201,
      body: JSON.stringify({
        name: "Approved Friend",
        description: "Now live",
        siteUrl: "https://approved.example.com",
        avatarUrl: "https://media.example.com/af.png",
        rssUrl: null,
        turnstileToken: "",
      }),
    });
    const fId = ((await applied2.res.json()) as { friend: { id: number } }).friend.id;
    const approved = await runMutation(`/api/v1/admin/friends/${fId}`, {
      method: "PATCH",
      body: JSON.stringify({ status: "approved" }),
    });
    expect(approved.renderedPaths.every((p) => p === "/friends" || p === "/en/friends")).toBe(true);
    expect(approved.renderedPaths).toContain("/friends");
    expect(approved.getHtml("/friends")).toContain("Approved Friend");

    const reordered = await runMutation("/api/v1/admin/friends/reorder", {
      method: "POST",
      body: JSON.stringify({ id: fId, afterId: 1 }),
    });
    expect(reordered.renderedPaths.every((p) => p === "/friends" || p === "/en/friends")).toBe(
      true,
    );
    expect(reordered.renderedPaths).toContain("/friends");

    const deleted = await runMutation(`/api/v1/admin/friends/${fId}`, { method: "DELETE" });
    expect(deleted.renderedPaths.every((p) => p === "/friends" || p === "/en/friends")).toBe(true);
    expect(deleted.renderedPaths).toContain("/friends");

    // Health check unchanged -> 0 renders
    clearObservations();
    await checkAllFriendsHealth(db, { fetchImpl: async () => new Response(null, { status: 200 }) });
    await drainQueue();
    expect(renderedPaths).toEqual([]);

    // Health check flipped -> ONLY /friends (and localized /en/friends)
    const flipped = await runMutation("/api/v1/admin/friends/check-health", { method: "POST" });
    for (const p of flipped.renderedPaths) {
      expect(p === "/friends" || p === "/en/friends").toBe(true);
    }
  });

  test("15. comments lifecycle isolates pending ops to 0 renders and approved ops (incl. parent delete) to post-a", async () => {
    const { runMutation } = await setupBlogHarness();

    // Admin create pending comment -> 0 renders
    const created = await runMutation("/api/v1/admin/comments", {
      method: "POST",
      expectedStatus: 201,
      body: JSON.stringify({
        entryId: 1,
        guestName: "Pending Guest",
        guestEmail: "pg@example.com",
        content: "Hold for review",
        status: "pending",
      }),
    });
    expect(created.renderedPaths).toEqual([]);
    const pendingCommentId = ((await created.res.json()) as { comment: { id: number } }).comment.id;

    // Reject & delete pending comment -> 0 renders
    expect(
      (
        await runMutation(`/api/v1/admin/comments/${pendingCommentId}`, {
          method: "PATCH",
          body: JSON.stringify({ status: "rejected" }),
        })
      ).renderedPaths,
    ).toEqual([]);
    expect(
      (await runMutation(`/api/v1/admin/comments/${pendingCommentId}`, { method: "DELETE" }))
        .renderedPaths,
    ).toEqual([]);

    // Delete approved parent comment (with child reply) -> ONLY /post/post-a (and /en/post/post-a)
    const delApproved = await runMutation("/api/v1/admin/comments/1", { method: "DELETE" });
    expect(
      delApproved.renderedPaths.every((p) => p === "/post/post-a" || p === "/en/post/post-a"),
    ).toBe(true);
    expect(delApproved.renderedPaths).toContain("/post/post-a");
    expect(delApproved.getHtml("/post/post-a")).not.toContain("Parent comment on A");
  });

  test("16. categories lifecycle updates affected category pages without rendering unrelated posts/friends/moments", async () => {
    const { runMutation } = await setupBlogHarness();

    const edited = await runMutation("/api/v1/admin/categories/1", {
      method: "PUT",
      body: JSON.stringify({ name: "Notes Renamed", description: "Updated desc" }),
    });
    expect(edited.getHtml("/categories/notes")).toContain("Notes Renamed");
    for (const untouched of ["/post/post-b", "/friends", "/moments"]) {
      expect(edited.renderedPaths).not.toContain(untouched);
    }

    const created = await runMutation("/api/v1/admin/categories", {
      method: "POST",
      expectedStatus: 201,
      body: JSON.stringify({
        slug: "guides",
        name: "Guides",
        description: "",
        parentId: null,
        sortOrder: 2,
      }),
    });
    const catId = ((await created.res.json()) as { category: { id: number } }).category.id;
    expect(created.hasPath("/categories/guides")).toBe(true);
    for (const untouched of ["/post/post-b", "/friends", "/moments"]) {
      expect(created.renderedPaths).not.toContain(untouched);
    }

    const deleted = await runMutation(`/api/v1/admin/categories/${catId}`, { method: "DELETE" });
    expect(deleted.hasPath("/categories/guides")).toBe(false);
    for (const untouched of ["/post/post-b", "/friends", "/moments"]) {
      expect(deleted.renderedPaths).not.toContain(untouched);
    }
  });

  test("17. media library lifecycle: unused upload/delete renders 0 pages; referenced variant refreshes post-a", async () => {
    const { runMutation } = await setupBlogHarness();

    // Upload brand-new unreferenced PNG
    const form = new FormData();
    form.append("file", new File([TINY_PNG], "unused.png", { type: "image/png" }));
    const uploaded = await runMutation("/api/v1/admin/media/upload", {
      method: "POST",
      expectedStatus: 201,
      body: form,
    });
    expect(uploaded.renderedPaths).toEqual([]);
    const mediaId = ((await uploaded.res.json()) as { item: { id: number } }).item.id;

    // Delete unused PNG
    const deleted = await runMutation(`/api/v1/admin/media/${mediaId}`, { method: "DELETE" });
    expect(deleted.renderedPaths).toEqual([]);

    // Upload a variant for media asset #1 (referenced as post-a cover image)
    const variantForm = new FormData();
    variantForm.append("preset", "sm");
    variantForm.append("width", "400");
    variantForm.append("height", "400");
    variantForm.append("file", new File([TINY_PNG], "cover-sm.webp", { type: "image/webp" }));
    const variantRes = await runMutation("/api/v1/admin/media/1/variants", {
      method: "POST",
      body: variantForm,
    });
    expect(variantRes.renderedPaths).toContain("/post/post-a");
    for (const untouched of ["/post/post-b", "/post/post-c", "/friends", "/moments"]) {
      expect(variantRes.renderedPaths).not.toContain(untouched);
    }
  });

  test("18. settings & modules: backend-only changes render 0 pages (indexed & unindexed); public changes stay scoped", async () => {
    const { runMutation } = await setupBlogHarness();

    for (const unindexed of [false, true]) {
      expect(
        (
          await runMutation(
            "/api/v1/admin/settings",
            {
              method: "PATCH",
              body: JSON.stringify({
                sections: { storage: { s3Region: unindexed ? "eu-west-1" : "us-west-2" } },
              }),
            },
            { unindexed },
          )
        ).renderedPaths,
      ).toEqual([]);

      expect(
        (
          await runMutation(
            "/api/v1/admin/settings",
            {
              method: "PATCH",
              body: JSON.stringify({ sections: { friends: { autoAccept: !unindexed } } }),
            },
            { unindexed },
          )
        ).renderedPaths,
      ).toEqual([]);

      expect(
        (
          await runMutation(
            "/api/v1/admin/settings",
            {
              method: "PATCH",
              body: JSON.stringify({
                sections: {
                  comments: {
                    requireApproval: !unindexed,
                    notifyOnReply: true,
                    notifyOnApproval: true,
                    cooldownSeconds: unindexed ? 45 : 30,
                    gravatarEnabled: true,
                    gravatarBaseUrl: "https://www.gravatar.com/avatar/",
                    imagesEnabled: false,
                    imageMaxCount: 2,
                    imageMaxSizeKb: 200,
                    imagesRequireApproval: true,
                  },
                },
              }),
            },
            { unindexed },
          )
        ).renderedPaths,
      ).toEqual([]);

      // Notification channel CRUD -> 0 renders
      const chan = await runMutation(
        "/api/v1/admin/notifications/channels",
        {
          method: "POST",
          expectedStatus: 201,
          body: JSON.stringify({
            name: unindexed ? "Webhook Unindexed" : "Webhook Indexed",
            providerId: "webhook",
            enabled: true,
            events: ["test.ping"],
            config: { url: "https://hooks.example.com/rin" },
          }),
        },
        { unindexed },
      );
      expect(chan.renderedPaths).toEqual([]);
      const chanId = ((await chan.res.json()) as { item: { id: number } }).item.id;
      expect(
        (
          await runMutation(
            `/api/v1/admin/notifications/channels/${chanId}`,
            { method: "DELETE" },
            { unindexed },
          )
        ).renderedPaths,
      ).toEqual([]);
    }

    // Public friends.noticeMd -> ONLY /friends (and /en/friends)
    const notice = await runMutation("/api/v1/admin/settings", {
      method: "PATCH",
      body: JSON.stringify({ sections: { friends: { noticeMd: "Fresh blogroll notice" } } }),
    });
    expect(notice.renderedPaths.every((p) => p === "/friends" || p === "/en/friends")).toBe(true);
    expect(notice.renderedPaths).toContain("/friends");
    expect(notice.getHtml("/friends")).toContain("Fresh blogroll notice");

    // Disable backend-only module (importer) -> 0 renders
    const disableBackend = await runMutation("/api/v1/admin/modules", {
      method: "PATCH",
      body: JSON.stringify({ modules: { importer: false } }),
    });
    expect(disableBackend.renderedPaths).toEqual([]);

    // Disable public module (moments) -> removes /moments from R2
    const disablePublic = await runMutation("/api/v1/admin/modules", {
      method: "PATCH",
      body: JSON.stringify({ modules: { moments: false } }),
    });
    expect(disablePublic.hasPath("/moments")).toBe(false);

    // Global site.name edit -> all active pages updated
    const renamedSite = await runMutation("/api/v1/admin/settings", {
      method: "PATCH",
      body: JSON.stringify({ siteName: "Rin Renamed Global" }),
    });
    expect(renamedSite.getHtml("/")).toContain("Rin Renamed Global");
    expect(renamedSite.getHtml("/post/post-a")).toContain("Rin Renamed Global");
    expect(renamedSite.getHtml("/friends")).toContain("Rin Renamed Global");
  });
});
