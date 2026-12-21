import authServerPlugin from "@openrin/plugin-auth/server";
import type { PluginMigration, ServerPluginDefinition } from "@openrin/plugin-kernel/server";
import rendererJsxSsrPlugin from "@openrin/plugin-renderer-jsx/ssr";
import themesServerPlugin from "@openrin/plugin-themes/server";
import { hashPassword } from "@openrin/server/crypto";
import { createWorkerHandler, type RegisteredSsrPluginEntry } from "@openrin/web-host";
import themeClassic from "../../packages/theme-classic/src/index.ts";
import aiSummaryServer from "../../plugins/ai-summary/src/server.ts";
import aiSummarySsr from "../../plugins/ai-summary/src/ssr.tsx";
import analyticsServer from "../../plugins/analytics/src/server.ts";
import analyticsSsr from "../../plugins/analytics/src/ssr.tsx";
import analyticsInsightsServer from "../../plugins/analytics-insights/src/server.ts";
import analyticsInsightsSsr from "../../plugins/analytics-insights/src/ssr.tsx";
import categoriesServer from "../../plugins/categories/src/server.ts";
import categoriesSsr from "../../plugins/categories/src/ssr.tsx";
import commentsServer from "../../plugins/comments/src/server.ts";
import commentsSsr from "../../plugins/comments/src/ssr.tsx";
import { ENTRIES_MIGRATIONS } from "../../plugins/entries/src/migrations.ts";
import entriesServer from "../../plugins/entries/src/server.ts";
import entriesSsr from "../../plugins/entries/src/ssr.tsx";
import friendsServer from "../../plugins/friends/src/server.ts";
import friendsSsr from "../../plugins/friends/src/ssr.tsx";
import { exportRinArchiveStream } from "../../plugins/importer/src/lib/importer-archive-export.ts";
import importerServer from "../../plugins/importer/src/server.ts";
import mediaServer from "../../plugins/media/src/server.ts";
import mediaSsr from "../../plugins/media/src/ssr.tsx";
import momentsServer from "../../plugins/moments/src/server.ts";
import momentsSsr from "../../plugins/moments/src/ssr.tsx";
import { prepareMirrorPlan } from "../../plugins/r2-mirror/src/mirror/plan.ts";
import r2MirrorServer from "../../plugins/r2-mirror/src/server.ts";
import revisionsServer from "../../plugins/revisions/src/server.ts";
import searchServer from "../../plugins/search/src/server.ts";
import searchSsr from "../../plugins/search/src/ssr.tsx";
import tagsServer from "../../plugins/tags/src/server.ts";
import tagsSsr from "../../plugins/tags/src/ssr.tsx";
import {
  createMockEnv,
  createSubsetSqliteDb,
  seedFriend,
  seedMoment,
  seedPublishedPost,
  toServerEntry,
} from "./matrix-helpers.ts";

interface IsolationSpec {
  serverPlugins: ServerPluginDefinition[];
  ssrPlugins: Array<{ id: string; plugin: unknown }>;
  seed?: (sqlite: import("bun:sqlite").Database, uid: number) => void;
  checks: Array<{
    path: string;
    method?: string;
    body?: unknown;
    auth?: boolean;
    expectedStatuses: number[];
    contains?: string;
  }>;
  extraCheck?: (ctx: { d1: D1Database; env: ReturnType<typeof createMockEnv> }) => Promise<void>;
}

const CASES: Record<string, IsolationSpec> = {
  "entries+comments": {
    serverPlugins: [entriesServer, commentsServer],
    ssrPlugins: [
      { id: "entries", plugin: entriesSsr },
      { id: "comments", plugin: commentsSsr },
    ],
    seed: (sqlite, uid) => seedPublishedPost(sqlite, uid, "iso-post", "Iso Post"),
    checks: [
      { path: "/", expectedStatuses: [200] },
      { path: "/post/iso-post", expectedStatuses: [200] },
      { path: "/api/v1/comments?entryId=1", expectedStatuses: [200] },
      {
        path: "/api/v1/comments",
        method: "POST",
        body: {
          entryId: 1,
          content: "Hello isolated comment",
          guestName: "Guest",
          guestEmail: "g@example.com",
        },
        expectedStatuses: [200, 201],
      },
    ],
  },
  "entries+media": {
    serverPlugins: [authServerPlugin, entriesServer, mediaServer],
    ssrPlugins: [
      { id: "entries", plugin: entriesSsr },
      { id: "media", plugin: mediaSsr },
    ],
    seed: (sqlite, uid) => seedPublishedPost(sqlite, uid, "iso-post", "Iso Post"),
    checks: [
      { path: "/", expectedStatuses: [200] },
      { path: "/post/iso-post", expectedStatuses: [200] },
      { path: "/api/v1/admin/media", auth: true, expectedStatuses: [200] },
    ],
  },
  "entries+tags": {
    serverPlugins: [entriesServer, tagsServer],
    ssrPlugins: [
      { id: "entries", plugin: entriesSsr },
      { id: "tags", plugin: tagsSsr },
    ],
    seed: (sqlite, uid) => seedPublishedPost(sqlite, uid, "iso-post", "Iso Post"),
    checks: [
      { path: "/", expectedStatuses: [200] },
      { path: "/post/iso-post", expectedStatuses: [200] },
      { path: "/api/v1/tags", expectedStatuses: [200] },
      { path: "/tags", expectedStatuses: [200] },
    ],
  },
  "entries+categories": {
    serverPlugins: [entriesServer, categoriesServer],
    ssrPlugins: [
      { id: "entries", plugin: entriesSsr },
      { id: "categories", plugin: categoriesSsr },
    ],
    seed: (sqlite, uid) => seedPublishedPost(sqlite, uid, "iso-post", "Iso Post"),
    checks: [
      { path: "/", expectedStatuses: [200] },
      { path: "/post/iso-post", expectedStatuses: [200] },
      { path: "/api/v1/categories", expectedStatuses: [200] },
    ],
  },
  "entries+search": {
    serverPlugins: [entriesServer, searchServer],
    ssrPlugins: [
      { id: "entries", plugin: entriesSsr },
      { id: "search", plugin: searchSsr },
    ],
    seed: (sqlite, uid) => seedPublishedPost(sqlite, uid, "iso-post", "Iso Post"),
    checks: [
      { path: "/", expectedStatuses: [200] },
      { path: "/search?q=minimal", expectedStatuses: [200] },
      { path: "/api/v1/search?q=minimal", expectedStatuses: [200] },
    ],
  },
  "entries+revisions": {
    serverPlugins: [authServerPlugin, entriesServer, revisionsServer],
    ssrPlugins: [{ id: "entries", plugin: entriesSsr }],
    seed: (sqlite, uid) => seedPublishedPost(sqlite, uid, "iso-post", "Iso Post"),
    checks: [
      { path: "/", expectedStatuses: [200] },
      { path: "/post/iso-post", expectedStatuses: [200] },
      { path: "/api/v1/admin/entries/1/revisions", auth: true, expectedStatuses: [200] },
    ],
  },
  "entries+ai-summary": {
    serverPlugins: [entriesServer, aiSummaryServer],
    ssrPlugins: [
      { id: "entries", plugin: entriesSsr },
      { id: "ai-summary", plugin: aiSummarySsr },
    ],
    seed: (sqlite, uid) => seedPublishedPost(sqlite, uid, "iso-post", "Iso Post"),
    checks: [
      { path: "/", expectedStatuses: [200] },
      { path: "/post/iso-post", expectedStatuses: [200] },
    ],
  },
  "entries+r2-mirror": {
    serverPlugins: [entriesServer, r2MirrorServer],
    ssrPlugins: [{ id: "entries", plugin: entriesSsr }],
    seed: (sqlite, uid) => seedPublishedPost(sqlite, uid, "iso-post", "Iso Post"),
    checks: [
      { path: "/", expectedStatuses: [200] },
      { path: "/post/iso-post", expectedStatuses: [200] },
    ],
    extraCheck: async ({ env }) => {
      const store = new Map<string, string>();
      const mockBucket = {
        get: async (k: string) => {
          const val = store.get(k);
          return val ? { text: async () => val, json: async () => JSON.parse(val) } : null;
        },
        put: async (k: string, v: string) => {
          store.set(k, v);
        },
        delete: async () => {},
        list: async () => ({ objects: [], truncated: false }),
      };
      const r2Env = { ...env, SITE_BUCKET: mockBucket as unknown as R2Bucket };
      const fullPlan = await prepareMirrorPlan(r2Env, { scope: "full" });
      if (!fullPlan?.pathsToWrite.includes("/post/iso-post")) {
        throw new Error(
          `r2-mirror full plan missing /post/iso-post: ${JSON.stringify(fullPlan?.pathsToWrite)}`,
        );
      }
      store.set(
        "_rin_mirror_manifest.json",
        JSON.stringify({
          version: 1,
          epoch: fullPlan.epoch,
          updatedAt: new Date().toISOString(),
          keys: fullPlan.pathsToWrite.map((p) =>
            p === "/" ? "index.html" : `${p.replace(/^\/+/, "")}/index.html`,
          ),
          entryKeys: fullPlan.entryKeys,
          entryTags: {},
        }),
      );
      const entryPlan = await prepareMirrorPlan(r2Env, { scope: "entry", entryId: 1 });
      if (!entryPlan?.pathsToWrite.includes("/post/iso-post")) {
        throw new Error(
          `r2-mirror entry plan missing /post/iso-post: ${JSON.stringify(entryPlan?.pathsToWrite)}`,
        );
      }
    },
  },
  "entries+analytics": {
    serverPlugins: [entriesServer, analyticsServer, analyticsInsightsServer],
    ssrPlugins: [
      { id: "entries", plugin: entriesSsr },
      { id: "analytics", plugin: analyticsSsr },
      { id: "analytics-insights", plugin: analyticsInsightsSsr },
    ],
    seed: (sqlite, uid) => seedPublishedPost(sqlite, uid, "iso-post", "Iso Post"),
    checks: [
      { path: "/", expectedStatuses: [200] },
      { path: "/post/iso-post", expectedStatuses: [200] },
      {
        path: "/api/v1/analytics/visit",
        method: "POST",
        body: { entryId: 1, path: "/post/iso-post" },
        expectedStatuses: [200, 204],
      },
    ],
  },
  "entries+importer": {
    serverPlugins: [entriesServer, importerServer],
    ssrPlugins: [{ id: "entries", plugin: entriesSsr }],
    seed: (sqlite, uid) => seedPublishedPost(sqlite, uid, "iso-post", "Iso Post"),
    checks: [
      { path: "/", expectedStatuses: [200] },
      { path: "/post/iso-post", expectedStatuses: [200] },
    ],
    extraCheck: async ({ d1, env }) => {
      const stream = await exportRinArchiveStream(d1 as never, env);
      const bytes = await new Response(stream).arrayBuffer();
      if (bytes.byteLength < 50)
        throw new Error(`Expected non-empty archive zip, got ${bytes.byteLength}B`);
    },
  },
  moments: {
    serverPlugins: [momentsServer],
    ssrPlugins: [{ id: "moments", plugin: momentsSsr }],
    seed: (sqlite, uid) => seedMoment(sqlite, uid),
    checks: [
      { path: "/moments", expectedStatuses: [200], contains: "A standalone moment." },
      { path: "/api/v1/moments", expectedStatuses: [200] },
    ],
  },
  friends: {
    serverPlugins: [authServerPlugin, friendsServer],
    ssrPlugins: [{ id: "friends", plugin: friendsSsr }],
    seed: (sqlite) => seedFriend(sqlite),
    checks: [
      { path: "/friends", expectedStatuses: [200], contains: "Rin Docs" },
      { path: "/api/v1/friends", expectedStatuses: [200] },
      {
        path: "/api/v1/admin/friends",
        method: "POST",
        auth: true,
        body: {
          name: "External Friend",
          description: "No media table required",
          avatarUrl: "https://example.com/avatar.png",
          siteUrl: "https://friend.example.com",
          status: "approved",
          sortOrder: 2,
        },
        expectedStatuses: [201],
      },
    ],
  },
};

function getMigrations(plugin: ServerPluginDefinition): readonly PluginMigration[] {
  return plugin.id === "entries" ? ENTRIES_MIGRATIONS : (plugin.migrations ?? []);
}

const caseName = process.argv[2] ?? "";
const spec = CASES[caseName];
if (!spec) throw new Error(`Unknown isolation case: ${caseName}`);

const db = createSubsetSqliteDb(spec.serverPlugins.map(getMigrations));
try {
  const now = new Date().toISOString();
  const pwHash = await hashPassword("admin123456");
  const uid = Number(
    db.sqlite.run(
      "INSERT INTO users (username, display_name, email, password_hash, role, status, created_at, updated_at) VALUES ('admin', 'Admin', 'admin@example.com', ?, 'admin', 'active', ?, ?)",
      [pwHash, now, now],
    ).lastInsertRowid,
  );
  spec.seed?.(db.sqlite, uid);
  const serverEntries = [
    toServerEntry(themesServerPlugin, { defaultEnabled: true, locked: true }),
    ...spec.serverPlugins.map((p) => toServerEntry(p, { defaultEnabled: true, locked: true })),
  ];
  const ssrEntries: RegisteredSsrPluginEntry[] = [
    { id: "renderer-jsx", defaultEnabled: true, load: () => rendererJsxSsrPlugin as never },
    ...spec.ssrPlugins.map((s) => ({
      id: s.id,
      defaultEnabled: true,
      load: () => s.plugin as never,
    })),
  ];
  const worker = createWorkerHandler({
    themes: [themeClassic],
    serverPlugins: serverEntries,
    ssrPlugins: ssrEntries,
    featureManifests: serverEntries.map((e) => e.manifest),
    forcedModuleIds: serverEntries.map((e) => e.id),
    aotDispatch: undefined,
    hasAdmin: false,
  });
  const env = createMockEnv(db.d1);
  let token = "";
  if (spec.checks.some((c) => c.auth)) {
    const loginRes = await worker.fetch(
      new Request("https://iso.example/api/v1/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username: "admin", password: "admin123456", mode: "token" }),
      }),
      env,
    );
    if (loginRes.status !== 200)
      throw new Error(`Login failed: ${loginRes.status} ${await loginRes.text()}`);
    token = ((await loginRes.json()) as { accessToken: string }).accessToken;
  }
  for (const check of spec.checks) {
    const headers: Record<string, string> = {};
    if (check.auth) headers.authorization = `Bearer ${token}`;
    if (check.body !== undefined) headers["content-type"] = "application/json";
    const res = await worker.fetch(
      new Request(`https://iso.example${check.path}`, {
        method: check.method ?? "GET",
        headers,
        ...(check.body !== undefined ? { body: JSON.stringify(check.body) } : {}),
      }),
      env,
    );
    const body = await res.text();
    if (/no such table:|SQLITE_ERROR/i.test(body)) {
      throw new Error(`${caseName} ${check.path} leaked SQL error: ${body.slice(0, 300)}`);
    }
    if (!check.expectedStatuses.includes(res.status)) {
      throw new Error(
        `${caseName} ${check.path} got ${res.status} (expected ${check.expectedStatuses.join("/")}): ${body.slice(0, 300)}`,
      );
    }
    if (check.contains && !body.includes(check.contains)) {
      throw new Error(`${caseName} ${check.path} missing expected content "${check.contains}"`);
    }
  }
  await spec.extraCheck?.({ d1: db.d1, env });
} finally {
  db.close();
}
