import { Database } from "bun:sqlite";
import { beforeEach, describe, expect, test } from "bun:test";
import type { AuthTokenResponse } from "@openrin/contracts";
import { BUNDLED_MIGRATIONS } from "@openrin/db/migrations";
import { RENDER_VERSION } from "@openrin/markdown/text";
import { createApiApp, type RinEnv } from "@openrin/server";
import {
  consumeWriteProvenance,
  createWriteProvenanceTracker,
  lookupAffectedPages,
  PAGE_INPUT_DEPS_R2_KEY,
  resetProvenanceRegistry,
  syncPageInputDepsInR2,
  wrapD1ForReadTrace,
  wrapD1ForWriteTrace,
} from "@openrin/server/input-provenance";
import { createBackgroundJob, findActiveJobByDedupeKey } from "@openrin/server/task-manager";
import { API_AOT_DISPATCH } from "../../.rin/generated/api-dispatch.ts";
import { BUNDLED_PLUGIN_MIGRATIONS } from "../../.rin/generated/plugin-migrations.ts";
import { hooks } from "../../packages/preset-blog/src/worker-hooks.ts";
import categoriesSsrPlugin from "../../plugins/categories/src/ssr.tsx";
import commentsSsrPlugin from "../../plugins/comments/src/ssr.tsx";
import entriesSsrPlugin from "../../plugins/entries/src/ssr.tsx";
import { checkAllFriendsHealth } from "../../plugins/friends/src/server/friends-health.ts";
import friendsSsrPlugin from "../../plugins/friends/src/ssr.tsx";
import { prepareMirrorPlan } from "../../plugins/r2-mirror/src/mirror/plan.ts";
import {
  claimMirrorPublisher,
  finishMirrorTaskIfLive,
} from "../../plugins/r2-mirror/src/mirror/task-job-sync.ts";
import { handleMirrorAfterApiMutation } from "../../plugins/r2-mirror/src/server/mirror-hooks.ts";
import tagsSsrPlugin from "../../plugins/tags/src/ssr.tsx";
import { createSqliteD1Mock } from "./d1-mock.ts";
import { createMockTaskQueue, TEST_BUILTIN_PLUGINS } from "./test-plugins.ts";

const ORIGIN = "https://blog.example.com";
const NOW = "2026-12-23T08:00:00.000Z";

interface SsrPageDef {
  id: string;
  load: (ctx: Record<string, unknown>, params: Record<string, string>) => Promise<unknown>;
}

type SsrExtFactory = (arg: Record<string, unknown>) => Record<string, unknown> | null;

function createMemoryR2() {
  const store = new Map<string, string>();
  const bucket = {
    async get(key: string) {
      const value = store.get(key);
      if (value === undefined) return null;
      return {
        text: async () => value,
        json: async () => JSON.parse(value),
      } as unknown as R2ObjectBody;
    },
    async head(key: string) {
      const value = store.get(key);
      if (value === undefined) return null;
      return { key, size: value.length } as unknown as R2Object;
    },
    async put(key: string, value: string | Uint8Array) {
      store.set(key, typeof value === "string" ? value : new TextDecoder().decode(value));
      return {} as R2Object;
    },
    async delete(key: string | string[]) {
      for (const k of Array.isArray(key) ? key : [key]) store.delete(k);
    },
    async list() {
      return {
        objects: [...store.entries()].map(([key, v]) => ({ key, size: v.length })),
        truncated: false,
      } as unknown as R2Objects;
    },
  } as unknown as R2Bucket;
  return { store, bucket };
}

function captureAllSsrPlugins() {
  const pages = new Map<string, SsrPageDef>();
  const batchExtensions = new Map<string, SsrExtFactory[]>();
  const mockSsr = {
    addNavItem: () => () => {},
    addSlot: () => () => {},
    addLiveFragment: () => () => {},
    addPage: (def: SsrPageDef) => {
      pages.set(def.id, def);
      return () => {};
    },
    extendPageBatch: (kind: string, fn: SsrExtFactory) => {
      const list = batchExtensions.get(kind) ?? [];
      list.push(fn);
      batchExtensions.set(kind, list);
      return () => {};
    },
  };
  const ctx = {
    require: (name: string) => (name === "ssr" ? mockSsr : undefined),
    service: () => undefined,
    onDispose: () => {},
  };
  for (const plugin of [
    entriesSsrPlugin,
    tagsSsrPlugin,
    categoriesSsrPlugin,
    friendsSsrPlugin,
    commentsSsrPlugin,
  ]) {
    plugin.apply(ctx as never, {} as never);
  }

  const buildContributors = (kind: string) =>
    (batchExtensions.get(kind) ?? []).map((factory) => {
      // As in web-host, parse using the contributor that built the statements and captured the traced DB.
      let active: {
        statements?: unknown[];
        parse?: (results: unknown[], state: Record<string, unknown>) => void;
      } | null = null;
      return {
        buildFilter: (session: unknown, params: Record<string, unknown>) => {
          const ext = factory({ db: session, params }) as {
            filter?: {
              whereSql: string;
              whereArgs: unknown[];
              rtt1Statements?: unknown[];
              parseRtt1?: (results: unknown[], state: Record<string, unknown>) => void;
            } | null;
          } | null;
          if (!ext?.filter) return null;
          const filter = ext.filter;
          return {
            whereSql: filter.whereSql,
            whereArgs: filter.whereArgs,
            rtt1Statements: filter.rtt1Statements ?? [],
            parseRtt1: filter.parseRtt1
              ? (results: unknown[], offset: number, state: Record<string, unknown>) => {
                  filter.parseRtt1!(
                    results.slice(offset, offset + (filter.rtt1Statements?.length ?? 0)),
                    state,
                  );
                  return filter.rtt1Statements?.length ?? 0;
                }
              : undefined,
          };
        },
        buildStatements: (session: unknown, params: Record<string, unknown>) => {
          active = factory({ db: session, params });
          return active?.statements ?? [];
        },
        parseResults: (
          results: unknown[],
          offset: number,
          state: Record<string, unknown>,
          _variants: unknown,
          stmtCount = 0,
        ) => {
          active?.parse?.(results.slice(offset, offset + stmtCount), state);
          return stmtCount;
        },
      };
    });

  const getBatchContributors = (kind: string) => buildContributors(kind);
  return { pages, getBatchContributors };
}

function toMirrorDecision(queuedMessages: Array<{ body: unknown }>): {
  mode: "none" | "deps" | "full";
  paths: string[];
  reason?: string;
} {
  const mirrorMsgs = queuedMessages
    .map(
      (m) =>
        m.body as { type?: string; data?: { scope?: string; paths?: string[]; reason?: string } },
    )
    .filter((b) => b?.type === "mirror:sync");
  if (mirrorMsgs.length === 0) return { mode: "none", paths: [] };
  const full = mirrorMsgs.find((m) => m.data?.scope === "full");
  if (full) {
    return { mode: "full", paths: [], reason: full.data?.reason };
  }
  const paths = [...new Set(mirrorMsgs.flatMap((m) => m.data?.paths ?? []))].sort();
  return { mode: "deps", paths };
}

async function setupHarness() {
  resetProvenanceRegistry();
  const sqlite = new Database(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  for (const mig of [...BUNDLED_MIGRATIONS, ...BUNDLED_PLUGIN_MIGRATIONS]) {
    sqlite.exec(mig.sql);
  }
  const db = createSqliteD1Mock(sqlite);
  const r2 = createMemoryR2();
  const queue = createMockTaskQueue();
  const env: RinEnv = {
    DB: db,
    SITE_BUCKET: r2.bucket,
    MIRROR_BUCKET: r2.bucket,
    SITE_ORIGIN: ORIGIN,
    TASK_QUEUE: queue.binding,
  };

  const api = createApiApp({
    plugins: TEST_BUILTIN_PLUGINS,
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

  // 1. Bootstrap admin user via real /v1/setup
  const setupRes = await api.fetch(
    new Request(`${ORIGIN}/v1/setup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        siteName: "Rin Matrix Blog",
        siteDescription: "Mirror invalidation test bed",
        defaultLocale: "zh-CN",
        username: "admin",
        password: "password123",
        mode: "token",
      }),
    }),
    env,
  );
  expect(setupRes.status).toBe(201);
  const { accessToken } = (await setupRes.json()) as AuthTokenResponse;
  const authHeaders = {
    Authorization: `Bearer ${accessToken}`,
    "Content-Type": "application/json",
  };

  // 2. Enable optional categories module so categoryId updates run end-to-end
  const enableCategoriesRes = await api.fetch(
    new Request(`${ORIGIN}/v1/admin/modules`, {
      method: "PATCH",
      headers: authHeaders,
      body: JSON.stringify({ modules: { categories: true } }),
    }),
    env,
  );
  expect(enableCategoriesRes.ok).toBe(true);

  // 3. Seed two posts, two tags, two categories, one approved friend, one approved comment, and initialized comments.config
  sqlite.exec(`
    INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES
      ('comments.config', '${JSON.stringify({ requireApproval: false, notifyOnReply: true, notifyOnApproval: true, cooldownSeconds: 20, gravatarEnabled: true, gravatarBaseUrl: "https://www.gravatar.com/avatar/", imagesEnabled: false, imageMaxCount: 2, imageMaxSizeKb: 200, imagesRequireApproval: true })}', 0, '${NOW}')
    ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json;
    INSERT INTO categories (id, slug, name, description, sort_order, created_at, updated_at) VALUES
      (1, 'notes', 'Notes', '', 0, '${NOW}', '${NOW}'),
      (2, 'diary', 'Diary', '', 1, '${NOW}', '${NOW}');
    INSERT INTO tags (id, slug, name, created_at) VALUES
      (1, 'tech', 'Tech', '${NOW}'),
      (2, 'life', 'Life', '${NOW}');
    INSERT INTO entries (id, slug, type, status, author_id, pinned, listed, allow_raw_html, category_id, cover_image, published_at, created_at, updated_at) VALUES
      (1, 'post-a', 'post', 'published', 1, 0, 1, 0, 1, 'https://media.example.com/a.png', '${NOW}', '${NOW}', '${NOW}'),
      (2, 'post-b', 'post', 'published', 1, 0, 1, 0, 2, 'https://media.example.com/b.png', '${NOW}', '${NOW}', '${NOW}');
    INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, toc_json, features_json, render_version, render_mode, plain_text, sort_order, updated_at) VALUES
      (1, 'zh-CN', 'Post A', 'Summary A', 'Body A', '<p>Body A</p>', '[]', '{}', ${RENDER_VERSION}, 'edge-fallback', 'Body A', 0, '${NOW}'),
      (2, 'zh-CN', 'Post B', 'Summary B', 'Body B', '<p>Body B</p>', '[]', '{}', ${RENDER_VERSION}, 'edge-fallback', 'Body B', 0, '${NOW}');
    INSERT INTO entry_tags (entry_id, tag_id, created_at) VALUES
      (1, 1, '${NOW}'),
      (2, 2, '${NOW}');
    INSERT INTO friends (id, name, description, avatar_url, site_url, rss_url, status, health_status, last_checked_at, sort_order, created_at, updated_at) VALUES
      (1, 'Friend One', 'Desc', 'https://media.example.com/f1.png', 'https://friend1.example.com/', NULL, 'approved', 'healthy', '${NOW}', 0, '${NOW}', '${NOW}');
    INSERT INTO comments (id, entry_id, guest_name, guest_email, content, status, created_at, updated_at) VALUES
      (1, 1, 'Alice', 'alice@example.com', 'Nice post!', 'approved', '${NOW}', '${NOW}');
  `);

  // 3. Build real _rin_mirror_deps.json via real SSR page loaders wrapped with read trace
  const ssr = captureAllSsrPlugins();
  const pageSpecs: Array<{ path: string; pageId: string; params: Record<string, string> }> = [
    { path: "/", pageId: "entries:home", params: {} },
    {
      path: "/post/post-a",
      pageId: "entries:detail",
      params: { lookup: "post-a", type: "post", decodedPath: "/post/post-a" },
    },
    {
      path: "/post/post-b",
      pageId: "entries:detail",
      params: { lookup: "post-b", type: "post", decodedPath: "/post/post-b" },
    },
    { path: "/tags", pageId: "tags-index", params: {} },
    { path: "/tags/tech", pageId: "tag-detail", params: { slug: "tech" } },
    { path: "/tags/life", pageId: "tag-detail", params: { slug: "life" } },
    { path: "/categories/notes", pageId: "category-detail", params: { slug: "notes" } },
    { path: "/categories/diary", pageId: "category-detail", params: { slug: "diary" } },
    { path: "/friends", pageId: "friends", params: {} },
  ];

  const depsByPath: Record<string, string[]> = {};
  const upserts: Array<{ path: string; tags: string[] }> = [];
  for (const spec of pageSpecs) {
    const deps = new Set<string>();
    const rdb = wrapD1ForReadTrace(db, deps);
    const page = ssr.pages.get(spec.pageId);
    if (!page) throw new Error(`Missing SSR page ${spec.pageId}`);
    const loaded = await page.load(
      {
        db: rdb,
        url: new URL(`${ORIGIN}${spec.path}`),
        locale: "zh-CN",
        siteHint: { pageSize: 10 },
        getBatchContributors: ssr.getBatchContributors,
      },
      spec.params,
    );
    expect(loaded).not.toBeNull();
    depsByPath[spec.path] = [...deps].sort();
    upserts.push({ path: spec.path, tags: [...deps] });
  }
  await syncPageInputDepsInR2(r2.bucket, upserts);

  // Clear setup jobs so each scenario measures strictly its own mutation
  sqlite.exec("DELETE FROM background_jobs;");
  queue.messages.length = 0;

  async function mutateAndInspect(
    apiPath: string,
    init: RequestInit & { expectedStatus?: number },
    options?: { unindexed?: boolean },
  ) {
    const { expectedStatus, ...fetchInit } = init;
    sqlite.exec("DELETE FROM background_jobs;");
    queue.messages.length = 0;

    const reqHeaders = new Headers(fetchInit.headers);
    if (!reqHeaders.has("Authorization"))
      reqHeaders.set("Authorization", authHeaders.Authorization);
    if (fetchInit.body && !reqHeaders.has("Content-Type")) {
      reqHeaders.set("Content-Type", "application/json");
    }

    const savedDeps = options?.unindexed ? r2.store.get(PAGE_INPUT_DEPS_R2_KEY) : undefined;
    if (options?.unindexed) r2.store.delete(PAGE_INPUT_DEPS_R2_KEY);

    try {
      const req = new Request(`${ORIGIN}${apiPath}`, { ...fetchInit, headers: reqHeaders });
      const res = await api.fetch(req, env);
      if (expectedStatus !== undefined) {
        expect(res.status).toBe(expectedStatus);
      } else {
        expect(res.ok).toBe(true);
      }
      const prov = consumeWriteProvenance(res) ?? { mutatedTags: [], structuralTables: [] };
      const lookup = await lookupAffectedPages(db, prov.mutatedTags, 200, r2.bucket);

      // Isolate mirror dispatch messages from API compile/notification queue messages
      queue.messages.length = 0;
      await handleMirrorAfterApiMutation({
        request: req,
        response: res,
        env,
        pathname: `/api${apiPath.split("?")[0]}`,
        method: (fetchInit.method ?? "GET").toUpperCase(),
        origin: ORIGIN,
        parsedBody: null,
        mutatedTags: prov.mutatedTags,
        affectedPaths: lookup.paths,
        overflow: lookup.overflow,
        structuralTables: prov.structuralTables,
      });
      const decision = toMirrorDecision(queue.messages);
      return { res, prov, lookup, ...decision };
    } finally {
      if (options?.unindexed && savedDeps !== undefined) {
        r2.store.set(PAGE_INPUT_DEPS_R2_KEY, savedDeps);
      }
    }
  }

  return { sqlite, db, r2, env, queue, authHeaders, depsByPath, mutateAndInspect };
}

function basePostAPayload(overrides: Record<string, unknown> = {}) {
  return {
    slug: "post-a",
    type: "post",
    status: "published",
    pinned: false,
    listed: true,
    allowRawHtml: false,
    coverImage: "https://media.example.com/a.png",
    publishedAt: NOW,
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

describe("end-to-end mirror invalidation matrix (HTTP API → provenance → R2 deps → mirror)", () => {
  beforeEach(() => {
    resetProvenanceRegistry();
  });

  test("seeded SSR deps map isolates post detail and friends from unrelated pages", async () => {
    const { depsByPath } = await setupHarness();
    expect(depsByPath["/post/post-a"]).toContain("entry:1");
    expect(depsByPath["/post/post-a"]).not.toContain("entry:2");
    expect(depsByPath["/post/post-a"]).not.toContain("entries:list");
    expect(depsByPath["/post/post-a"]).toContain("category:1");
    expect(depsByPath["/post/post-a"]).toContain("tag:1");
    expect(depsByPath["/post/post-a"]).toContain("comments:entry:1");
    for (const tag of ["tags:list", "entry_tags:list", "categories:list", "table:comments"]) {
      expect(depsByPath["/post/post-a"]).not.toContain(tag);
    }
    expect(depsByPath["/friends"]).toContain("friends:list");
    expect(depsByPath["/friends"]).not.toContain("table:friends");
    expect(depsByPath["/tags/tech"]).toContain("entry:1");
    expect(depsByPath["/tags/tech"]).not.toContain("entry:2");
    expect(depsByPath["/tags/tech"]).not.toContain("entries:list");
    expect(depsByPath["/categories/notes"]).toContain("entry:1");
    expect(depsByPath["/categories/notes"]).not.toContain("entry:2");
    expect(depsByPath["/categories/notes"]).not.toContain("entries:list");
  });

  test("content_md-only edit defers mirror until compile completes and scopes deps to post-a and its archives", async () => {
    const { mutateAndInspect } = await setupHarness();
    const out = await mutateAndInspect("/v1/admin/entries/1", {
      method: "PUT",
      body: JSON.stringify(
        basePostAPayload({
          translations: [
            { locale: "zh-CN", title: "Post A", summary: "Summary A", contentMd: "Body A updated" },
          ],
        }),
      ),
    });
    expect(out.prov.structuralTables).toEqual([]);
    expect(out.res.headers.get("X-Rin-Task-Defer-Mirror")).toBe("1");
    expect(out.mode).toBe("none");
    expect(out.lookup.overflow).toBe(false);
    expect(out.lookup.paths).toContain("/post/post-a");
    expect(out.lookup.paths).toContain("/tags/tech");
    expect(out.lookup.paths).toContain("/categories/notes");
    expect(out.lookup.paths).not.toContain("/");
    expect(out.lookup.paths).not.toContain("/post/post-b");
    expect(out.lookup.paths).not.toContain("/tags/life");
    expect(out.lookup.paths).not.toContain("/categories/diary");
    expect(out.lookup.paths).not.toContain("/friends");
  });

  test("coverImage-only edit refreshes post-a, home, and its archives (no full rebuild)", async () => {
    const { mutateAndInspect } = await setupHarness();
    const out = await mutateAndInspect("/v1/admin/entries/1", {
      method: "PUT",
      body: JSON.stringify(basePostAPayload({ coverImage: "https://media.example.com/a-new.png" })),
    });
    expect(out.prov.structuralTables).toEqual([]);
    expect(out.mode).toBe("deps");
    expect(out.paths).toContain("/");
    expect(out.paths).toContain("/post/post-a");
    expect(out.paths).toContain("/tags/tech");
    expect(out.paths).toContain("/categories/notes");
    expect(out.paths).not.toContain("/post/post-b");
    expect(out.paths).not.toContain("/tags/life");
    expect(out.paths).not.toContain("/categories/diary");
    expect(out.paths).not.toContain("/friends");
  });

  test("title/summary edit refreshes post-a, home, and its archives (no full rebuild)", async () => {
    const { mutateAndInspect } = await setupHarness();
    const out = await mutateAndInspect("/v1/admin/entries/1", {
      method: "PUT",
      body: JSON.stringify(
        basePostAPayload({
          translations: [
            { locale: "zh-CN", title: "Post A v2", summary: "Summary A v2", contentMd: "Body A" },
          ],
        }),
      ),
    });
    expect(out.prov.structuralTables).toEqual([]);
    expect(out.mode).toBe("deps");
    expect(out.paths).toContain("/");
    expect(out.paths).toContain("/post/post-a");
    expect(out.paths).toContain("/tags/tech");
    expect(out.paths).toContain("/categories/notes");
    expect(out.paths).not.toContain("/post/post-b");
    expect(out.paths).not.toContain("/friends");
  });

  test("adding a new translation locale (en) does not trigger a full rebuild", async () => {
    const { mutateAndInspect } = await setupHarness();
    const out = await mutateAndInspect("/v1/admin/entries/1", {
      method: "PUT",
      body: JSON.stringify(
        basePostAPayload({
          translations: [
            { locale: "zh-CN", title: "Post A", summary: "Summary A", contentMd: "Body A" },
            { locale: "en", title: "Post A EN", summary: "Summary EN", contentMd: "Body EN" },
          ],
        }),
      ),
    });
    expect(out.prov.structuralTables).toEqual([]);
    expect(out.mode).toBe("deps");
    expect(out.paths).toContain("/post/post-a");
    expect(out.paths).not.toContain("/post/post-b");
    expect(out.paths).not.toContain("/friends");
  });

  test("updating allowRawHtml or passwordHint stays scoped to post-a and its archives", async () => {
    const { mutateAndInspect } = await setupHarness();
    const out = await mutateAndInspect("/v1/admin/entries/1", {
      method: "PUT",
      body: JSON.stringify(
        basePostAPayload({ allowRawHtml: true, passwordHint: "hint ignored without password" }),
      ),
    });
    expect(out.prov.structuralTables).toEqual([]);
    // Changing allowRawHtml defers the mirror rebuild until async recompilation completes.
    expect(out.res.headers.get("X-Rin-Task-Defer-Mirror")).toBe("1");
    expect(out.mode).toBe("none");
    expect(out.lookup.overflow).toBe(false);
    expect(out.lookup.paths).toContain("/post/post-a");
    expect(out.lookup.paths).not.toContain("/");
    expect(out.lookup.paths).not.toContain("/post/post-b");
    expect(out.lookup.paths).not.toContain("/friends");
  });

  test("quick-toggling pinned does not overwrite listed or trigger full rebuild; no-op is none", async () => {
    const { mutateAndInspect } = await setupHarness();
    const pin = await mutateAndInspect("/v1/admin/entries/1", {
      method: "PATCH",
      body: JSON.stringify({ pinned: true }),
    });
    expect(pin.prov.structuralTables).toEqual([]);
    expect(pin.mode).toBe("deps");
    expect(pin.paths).toContain("/");
    expect(pin.paths).toContain("/post/post-a");
    expect(pin.paths).not.toContain("/post/post-b");
    expect(pin.paths).not.toContain("/friends");

    const noop = await mutateAndInspect("/v1/admin/entries/1", {
      method: "PATCH",
      body: JSON.stringify({ pinned: true }),
    });
    expect(noop.prov.structuralTables).toEqual([]);
    expect(noop.mode).toBe("none");
  });

  test("quick-toggling listed triggers full rebuild for pagination/archive soundness", async () => {
    const { mutateAndInspect } = await setupHarness();
    const out = await mutateAndInspect("/v1/admin/entries/1", {
      method: "PATCH",
      body: JSON.stringify({ listed: false }),
    });
    expect(out.prov.structuralTables).toContain("entries");
    expect(out.mode).toBe("full");
  });

  test("creating a draft entry with explicit slug does not trigger full rebuild", async () => {
    const { mutateAndInspect } = await setupHarness();
    const out = await mutateAndInspect("/v1/admin/entries", {
      method: "POST",
      expectedStatus: 201,
      body: JSON.stringify({
        slug: "unpublished-draft",
        type: "post",
        status: "draft",
        pinned: false,
        listed: true,
        tagSlugs: [],
        translations: [
          { locale: "zh-CN", title: "Draft", summary: "WIP", contentMd: "Not live yet" },
        ],
      }),
    });
    expect(out.prov.structuralTables).toEqual([]);
    expect(out.mode).not.toBe("full");
  });

  test("changing tagSlugs or categoryId triggers full rebuild while unchanged stays deps", async () => {
    const { mutateAndInspect } = await setupHarness();
    const addTag = await mutateAndInspect("/v1/admin/entries/1", {
      method: "PUT",
      body: JSON.stringify(basePostAPayload({ tagSlugs: ["tech", "life"] })),
    });
    expect(addTag.mode).toBe("full");

    const moveCategory = await mutateAndInspect("/v1/admin/entries/1", {
      method: "PUT",
      body: JSON.stringify(basePostAPayload({ tagSlugs: ["tech", "life"], categoryId: 2 })),
    });
    expect(moveCategory.prov.structuralTables).toContain("entries");
    expect(moveCategory.mode).toBe("full");
  });

  test("guest friend application causes 0 refreshes; approve/edit/delete refreshes only /friends", async () => {
    const { mutateAndInspect } = await setupHarness();
    const applied = await mutateAndInspect("/v1/friends/apply", {
      method: "POST",
      expectedStatus: 201,
      body: JSON.stringify({
        name: "Pending Pal",
        description: "Waiting for review",
        siteUrl: "https://pending.example.com",
        avatarUrl: "https://media.example.com/p.png",
        rssUrl: null,
        turnstileToken: "",
      }),
    });
    expect(applied.prov.mutatedTags).toEqual([]);
    expect(applied.prov.structuralTables).toEqual([]);
    expect(applied.mode).toBe("none");

    const appliedBody = (await applied.res.json()) as { friend: { id: number } };
    const friendId = appliedBody.friend.id;

    const approved = await mutateAndInspect(`/v1/admin/friends/${friendId}`, {
      method: "PATCH",
      body: JSON.stringify({ status: "approved" }),
    });
    expect(approved.prov.structuralTables).toEqual([]);
    expect(approved.mode).toBe("deps");
    expect(approved.paths).toEqual(["/friends"]);

    const deleted = await mutateAndInspect(`/v1/admin/friends/${friendId}`, {
      method: "DELETE",
    });
    expect(deleted.prov.structuralTables).toEqual([]);
    expect(deleted.mode).toBe("deps");
    expect(deleted.paths).toEqual(["/friends"]);
  });

  test("friend health check emits 0 refreshes when unchanged and /friends only when status flips", async () => {
    const { db, r2, env, sqlite, queue } = await setupHarness();
    const eightHoursAgo = new Date(Date.now() - 8 * 60 * 60 * 1000).toISOString();
    sqlite.prepare("UPDATE friends SET last_checked_at = ?").run(eightHoursAgo);

    // Unchanged: healthy -> healthy
    const unchangedTracker = createWriteProvenanceTracker();
    await checkAllFriendsHealth(wrapD1ForWriteTrace(db, unchangedTracker), {
      fetchImpl: async () => new Response(null, { status: 200 }),
    });
    expect([...unchangedTracker.mutatedTags]).toEqual([]);
    expect([...unchangedTracker.structuralTables]).toEqual([]);

    // Changed: healthy -> unreachable
    sqlite.exec("DELETE FROM background_jobs;");
    queue.messages.length = 0;
    const flippedTracker = createWriteProvenanceTracker();
    await checkAllFriendsHealth(wrapD1ForWriteTrace(db, flippedTracker), {
      fetchImpl: async () => new Response(null, { status: 500 }),
    });
    expect([...flippedTracker.structuralTables]).toEqual([]);
    const lookup = await lookupAffectedPages(db, [...flippedTracker.mutatedTags], 200, r2.bucket);
    expect(lookup.paths).toEqual(["/friends"]);

    await handleMirrorAfterApiMutation({
      request: new Request(`${ORIGIN}/api/v1/admin/friends/check-health`, { method: "POST" }),
      response: new Response(JSON.stringify({ ok: true }), {
        headers: { "Content-Type": "application/json" },
      }),
      env,
      pathname: "/api/v1/admin/friends/check-health",
      method: "POST",
      origin: ORIGIN,
      parsedBody: null,
      mutatedTags: [...flippedTracker.mutatedTags],
      affectedPaths: lookup.paths,
      overflow: lookup.overflow,
      structuralTables: [...flippedTracker.structuralTables],
    });
    expect(toMirrorDecision(queue.messages)).toEqual({ mode: "deps", paths: ["/friends"] });

    // Recovery: unreachable -> healthy refreshes /friends
    sqlite.exec("DELETE FROM background_jobs;");
    queue.messages.length = 0;
    const recoveredTracker = createWriteProvenanceTracker();
    await checkAllFriendsHealth(wrapD1ForWriteTrace(db, recoveredTracker), {
      force: true,
      fetchImpl: async () => new Response(null, { status: 200 }),
    });
    expect([...recoveredTracker.structuralTables]).toEqual([]);
    const recoveryLookup = await lookupAffectedPages(
      db,
      [...recoveredTracker.mutatedTags],
      200,
      r2.bucket,
    );
    expect(recoveryLookup.paths).toEqual(["/friends"]);
    await handleMirrorAfterApiMutation({
      request: new Request(`${ORIGIN}/api/v1/admin/friends/check-health`, { method: "POST" }),
      response: new Response(JSON.stringify({ ok: true }), {
        headers: { "Content-Type": "application/json" },
      }),
      env,
      pathname: "/api/v1/admin/friends/check-health",
      method: "POST",
      origin: ORIGIN,
      parsedBody: null,
      mutatedTags: [...recoveredTracker.mutatedTags],
      affectedPaths: recoveryLookup.paths,
      overflow: recoveryLookup.overflow,
      structuralTables: [...recoveredTracker.structuralTables],
    });
    expect(toMirrorDecision(queue.messages)).toEqual({ mode: "deps", paths: ["/friends"] });
  });

  test("backend-only plugin settings cause 0 refreshes on both indexed and unindexed R2", async () => {
    const { mutateAndInspect } = await setupHarness();

    for (const unindexed of [false, true]) {
      const storage = await mutateAndInspect(
        "/v1/admin/settings",
        {
          method: "PATCH",
          body: JSON.stringify({
            sections: {
              storage: {
                s3Region: unindexed ? "us-east-1" : "us-west-2",
              },
            },
          }),
        },
        { unindexed },
      );
      expect(storage.mode).toBe("none");

      const friendsCfg = await mutateAndInspect(
        "/v1/admin/settings",
        {
          method: "PATCH",
          body: JSON.stringify({
            sections: {
              friends: { autoAccept: !unindexed },
            },
          }),
        },
        { unindexed },
      );
      expect(friendsCfg.mode).toBe("none");

      const commentsCfg = await mutateAndInspect(
        "/v1/admin/settings",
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
                imagesRequireApproval: !unindexed,
              },
            },
          }),
        },
        { unindexed },
      );
      expect(commentsCfg.mode).toBe("none");
    }

    // Toggling imagesEnabled (read by entry SSR) invalidates entry pages
    const imagesToggle = await mutateAndInspect("/v1/admin/settings", {
      method: "PATCH",
      body: JSON.stringify({
        sections: {
          comments: {
            requireApproval: false,
            notifyOnReply: true,
            notifyOnApproval: true,
            cooldownSeconds: 30,
            gravatarEnabled: true,
            gravatarBaseUrl: "https://www.gravatar.com/avatar/",
            imagesEnabled: true,
            imageMaxCount: 2,
            imageMaxSizeKb: 200,
            imagesRequireApproval: true,
          },
        },
      }),
    });
    expect(imagesToggle.mode).toBe("deps");
    expect(imagesToggle.paths).toContain("/post/post-a");

    // Public friends.noticeMd refreshes only /friends
    const notice = await mutateAndInspect("/v1/admin/settings", {
      method: "PATCH",
      body: JSON.stringify({
        sections: {
          friends: { noticeMd: "Welcome to my blogroll!" },
        },
      }),
    });
    expect(notice.prov.structuralTables).toEqual([]);
    expect(notice.mode).toBe("deps");
    expect(notice.paths).toEqual(["/friends"]);
  });

  test("module toggle documents current @openrin/server GLOBAL_STRUCTURAL_SETTINGS full rebuild contract", async () => {
    const { mutateAndInspect } = await setupHarness();
    const out = await mutateAndInspect("/v1/admin/modules", {
      method: "PATCH",
      body: JSON.stringify({ modules: { moments: false } }),
    });
    expect(out.prov.structuralTables).toContain("setting:modules.states");
    expect(out.mode).toBe("full");
  });
});

describe("precise public mutation targets", () => {
  beforeEach(() => resetProvenanceRegistry());

  test("mixed entry bulk operations keep only published IDs", async () => {
    const { sqlite, mutateAndInspect } = await setupHarness();
    sqlite.exec("UPDATE entries SET status = 'draft' WHERE id = 2");
    for (const action of ["pin", "delete"]) {
      const out = await mutateAndInspect("/v1/admin/entries/batch", {
        method: "POST",
        body: JSON.stringify({ action, ids: [1, 2] }),
      });
      expect(out.prov.mutatedTags).toContain("entry:1");
      expect(out.prov.mutatedTags).not.toContain("entry:2");
      expect(out.lookup.paths).not.toContain("/post/post-b");
    }
  });

  for (const categoryId of [1, 2])
    test(`retagging plus compilation keeps the entry target (category ${categoryId})`, async () => {
      const { mutateAndInspect } = await setupHarness();
      const out = await mutateAndInspect("/v1/admin/entries/1", {
        method: "PUT",
        body: JSON.stringify(
          basePostAPayload({
            categoryId,
            tagSlugs: ["life"],
            translations: [
              { locale: "zh-CN", title: "Post A", summary: "Summary A", contentMd: "changed" },
            ],
          }),
        ),
      });
      expect(out.prov.structuralTables).toContain("entry_tags");
      expect(out.prov.mutatedTags).toContain("entry:1");
      expect(out.prov.mutatedTags).not.toContain("entry:2");
      expect(out.res.headers.get("X-Rin-Task-Defer-Mirror")).toBeNull();
    });

  for (const bulk of [false, true])
    test(`deleting pending parent detaches approved children (bulk=${bulk})`, async () => {
      const { sqlite, mutateAndInspect } = await setupHarness();
      sqlite.exec(`UPDATE comments SET status = 'pending' WHERE id = 1;
      INSERT INTO comments (entry_id,parent_id,guest_name,guest_email,content,status,created_at,updated_at)
      VALUES (1,1,'Guest','guest@example.com','reply','approved','${NOW}','${NOW}')`);
      const out = await mutateAndInspect(
        bulk ? "/v1/admin/comments/batch" : "/v1/admin/comments/1",
        bulk
          ? { method: "POST", body: JSON.stringify({ action: "delete", ids: [1] }) }
          : { method: "DELETE" },
      );
      expect(out.prov.mutatedTags).toContain("comments:entry:1");
      expect(out.prov.mutatedTags).not.toContain("table:comments");
      expect(out.paths).toEqual(["/post/post-a"]);
    });
});

describe("cold API dispatch and pending mirror readers", () => {
  test("the first AOT module request refines backend-only provenance before snapshotting", async () => {
    const { env, authHeaders } = await setupHarness();
    const api = createApiApp({ plugins: TEST_BUILTIN_PLUGINS, aotDispatch: API_AOT_DISPATCH });
    const response = await api.fetch(
      new Request(`${ORIGIN}/v1/admin/modules`, {
        method: "PATCH",
        headers: authHeaders,
        body: JSON.stringify({ modules: { importer: false } }),
      }),
      env,
    );
    expect(response.status).toBe(200);
    const trace = consumeWriteProvenance(response);
    expect(trace).not.toBeNull();
    expect(trace!.mutatedTags).not.toContain("site:modules");
    expect(trace!.structuralTables).not.toContain("setting:modules.states");
  });

  test("an approved comment deletion before a page's first index write survives a lookup miss", async () => {
    const { db, env, authHeaders, r2, queue } = await setupHarness();
    const api = createApiApp({
      plugins: TEST_BUILTIN_PLUGINS,
      onKernelInit: hooks.onApiKernelInit,
    });
    r2.store.set(PAGE_INPUT_DEPS_R2_KEY, JSON.stringify({ byPath: { "/": ["entries:list"] } }));
    const first = (await createBackgroundJob(db, {
      type: "mirror:sync",
      dedupeKey: "mirror:full",
    }))!;
    expect(await claimMirrorPublisher(db, first.id, first.generation)).toBe(true);
    const response = await api.fetch(
      new Request(`${ORIGIN}/v1/admin/comments/1`, {
        method: "DELETE",
        headers: authHeaders,
      }),
      env,
    );
    expect(response.status).toBe(200);
    const trace = consumeWriteProvenance(response)!;
    expect((await lookupAffectedPages(db, trace.mutatedTags, 200, r2.bucket)).paths).toEqual([]);
    const pending = (await findActiveJobByDedupeKey(db, "mirror:deps"))!;
    expect(pending.meta.targets).toContain("comments:entry:1");
    expect(queue.messages.some((m) => (m.body as { type: string }).type === "mirror:sync")).toBe(
      true,
    );
    await syncPageInputDepsInR2(r2.bucket, [{ path: "/post/post-a", tags: ["comments:entry:1"] }]);
    r2.store.set(
      "_rin_mirror_manifest.json",
      JSON.stringify({ epoch: 1, keys: ["index.html", "post/post-a/index.html"] }),
    );
    await finishMirrorTaskIfLive(db, first.id, first.generation, "completed");
    const plan = await prepareMirrorPlan(
      env,
      { scope: "deps", targets: pending.meta.targets as string[] },
      "first-primary",
    );
    expect(plan?.pathsToWrite).toEqual(["/post/post-a"]);
  });
});

test("a malformed dependency row cannot hide a public write from the host", async () => {
  const { db, env, authHeaders, r2 } = await setupHarness();
  const api = createApiApp({ plugins: TEST_BUILTIN_PLUGINS, onKernelInit: hooks.onApiKernelInit });
  r2.store.set(
    PAGE_INPUT_DEPS_R2_KEY,
    JSON.stringify({
      byPath: { "/": ["entries:list"], "/post/post-a": "comments:entry:1" },
    }),
  );
  const response = await api.fetch(
    new Request(`${ORIGIN}/v1/admin/comments/1`, {
      method: "DELETE",
      headers: authHeaders,
    }),
    env,
  );
  expect(response.status).toBe(200);
  const trace = consumeWriteProvenance(response)!;
  expect(await lookupAffectedPages(db, trace.mutatedTags, 200, r2.bucket)).toMatchObject({
    hasIndex: true,
    paths: [],
  });
  const job = await findActiveJobByDedupeKey(db, "mirror:full");
  expect(job?.meta.scope).toBe("full");
});
