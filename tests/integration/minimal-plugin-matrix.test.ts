import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { buildApp } from "@openrin/cli";
import { ENTRIES_MIGRATIONS } from "../../plugins/entries/src/migrations.ts";
import friendsServer from "../../plugins/friends/src/server.ts";
import momentsServer from "../../plugins/moments/src/server.ts";
import {
  cleanupTempWorkspace,
  createMockEnv,
  createSubsetSqliteDb,
  createTempBuildWorkspace,
  formatBundleStats,
  loadCompiledWorker,
  RIN_ROOT,
  seedBaseUser,
  seedFriend,
  seedMoment,
  seedPublishedPost,
} from "./matrix-helpers.ts";

function assertNoSqlTableError(body: string, context: string): void {
  expect(body, `${context} leaked missing-table error`).not.toMatch(/no such table:/i);
  expect(body, `${context} leaked SQLITE_ERROR`).not.toMatch(/SQLITE_ERROR/i);
}

describe("Part A — Full-Build + Compiled Worker Smoke Matrix", () => {
  test("A1: No-Admin Public-Only Blog (theme-classic + renderer-jsx + themes + entries)", async () => {
    const ws = createTempBuildWorkspace("a1-no-admin-blog", {
      workspacePlugins: ["entries"],
      config: {
        admin: false,
        workerHooksModule: resolve(RIN_ROOT, "worker-hooks.ts"),
        plugins: [
          "@openrin/theme-classic",
          "@openrin/plugin-renderer-jsx",
          "@openrin/plugin-themes",
          "plugins/entries",
        ],
        lockedPlugins: ["renderer-jsx", "entries"],
      },
    });
    const db = createSubsetSqliteDb([ENTRIES_MIGRATIONS]);
    try {
      await buildApp(ws);
      console.log(formatBundleStats("A1-no-admin-blog", ws));

      expect(existsSync(resolve(ws, ".rin/dist/web/client/admin"))).toBe(false);
      expect(readFileSync(resolve(ws, ".rin/dist/web/client/_headers"), "utf8")).not.toContain(
        "/admin/",
      );

      const userId = seedBaseUser(db.sqlite);
      seedPublishedPost(db.sqlite, userId, "hello-a1", "Hello A1");

      const worker = await loadCompiledWorker(ws);
      const env = createMockEnv(db.d1, resolve(ws, ".rin/dist/web/client"));

      const adminRes = await worker.fetch(new Request("https://a1.example/admin/"), env);
      expect(adminRes.status).toBe(404);

      const healthRes = await worker.fetch(new Request("https://a1.example/api/v1/health"), env);
      expect(healthRes.status).toBe(200);
      expect(
        ((await healthRes.json()) as { embeddedAdminEnabled: boolean }).embeddedAdminEnabled,
      ).toBe(false);

      for (const path of [
        "/",
        "/post/hello-a1",
        "/archive",
        "/sitemap.xml",
        "/sitemap.xsl",
        "/rss.xml",
      ]) {
        const res = await worker.fetch(new Request(`https://a1.example${path}`), env);
        const text = await res.text();
        assertNoSqlTableError(text, `A1 ${path}`);
        expect(res.status, `A1 ${path} status (body: ${text.slice(0, 200)})`).toBe(200);
      }
    } finally {
      db.close();
      cleanupTempWorkspace(ws);
    }
  }, 45_000);

  test("A2: Blog-Core-Removed Site (no entries, no admin; moments + friends)", async () => {
    const ws = createTempBuildWorkspace("a2-no-entries", {
      workspacePlugins: ["moments", "friends"],
      config: {
        admin: false,
        workerHooksModule: resolve(RIN_ROOT, "worker-hooks.ts"),
        plugins: [
          "@openrin/theme-classic",
          "@openrin/plugin-renderer-jsx",
          "@openrin/plugin-themes",
          "plugins/moments",
          "plugins/friends",
        ],
        lockedPlugins: ["renderer-jsx", "moments", "friends"],
      },
    });
    const db = createSubsetSqliteDb([momentsServer.migrations!, friendsServer.migrations!]);
    try {
      await buildApp(ws);
      console.log(formatBundleStats("A2-no-entries", ws));

      expect(existsSync(resolve(ws, ".rin/dist/web/client/admin"))).toBe(false);

      const userId = seedBaseUser(db.sqlite);
      seedMoment(db.sqlite, userId);
      seedFriend(db.sqlite);

      const worker = await loadCompiledWorker(ws);
      const env = createMockEnv(db.d1, resolve(ws, ".rin/dist/web/client"));

      const momentsRes = await worker.fetch(new Request("https://a2.example/moments"), env);
      const momentsHtml = await momentsRes.text();
      assertNoSqlTableError(momentsHtml, "A2 /moments");
      expect(momentsRes.status).toBe(200);
      expect(momentsHtml).toContain("A standalone moment.");

      const friendsRes = await worker.fetch(new Request("https://a2.example/friends"), env);
      const friendsHtml = await friendsRes.text();
      assertNoSqlTableError(friendsHtml, "A2 /friends");
      expect(friendsRes.status).toBe(200);
      expect(friendsHtml).toContain("Rin Docs");

      for (const [path, expected] of [
        ["/", [200, 404]],
        ["/post/nonexistent", [404]],
        ["/admin/", [404]],
        ["/rss.xml", [404]],
        ["/atom.xml", [404]],
        ["/feed.json", [404]],
        ["/sitemap.xml", [404]],
        ["/sitemap.xsl", [404]],
      ] as const) {
        const res = await worker.fetch(new Request(`https://a2.example${path}`), env);
        const text = await res.text();
        assertNoSqlTableError(text, `A2 ${path}`);
        expect(expected as readonly number[], `A2 ${path} returned ${res.status}`).toContain(
          res.status,
        );
      }
    } finally {
      db.close();
      cleanupTempWorkspace(ws);
    }
  }, 45_000);

  test("A3: Minimal Full Blog with Admin (all 13 optional blog plugins omitted)", async () => {
    const ws = createTempBuildWorkspace("a3-min-admin-blog", {
      workspacePlugins: ["entries"],
      config: {
        workerHooksModule: resolve(RIN_ROOT, "worker-hooks.ts"),
        plugins: [
          "@openrin/theme-classic",
          "@openrin/plugin-renderer-jsx",
          "@openrin/plugin-themes",
          "@openrin/plugin-auth",
          "@openrin/plugin-admin-console",
          "@openrin/plugin-modules",
          "plugins/entries",
        ],
        lockedPlugins: ["admin-console", "auth", "entries", "renderer-jsx", "modules"],
      },
    });
    const db = createSubsetSqliteDb([ENTRIES_MIGRATIONS]);
    try {
      await buildApp(ws);
      console.log(formatBundleStats("A3-min-admin-blog", ws));

      expect(existsSync(resolve(ws, ".rin/dist/web/client/admin/index.html"))).toBe(true);

      const userId = seedBaseUser(db.sqlite);
      seedPublishedPost(db.sqlite, userId, "hello-a3", "Hello A3");

      const worker = await loadCompiledWorker(ws);
      const env = createMockEnv(db.d1, resolve(ws, ".rin/dist/web/client"));

      const healthRes = await worker.fetch(new Request("https://a3.example/api/v1/health"), env);
      expect(healthRes.status).toBe(200);
      expect(
        ((await healthRes.json()) as { embeddedAdminEnabled: boolean }).embeddedAdminEnabled,
      ).toBe(true);

      const siteRes = await worker.fetch(new Request("https://a3.example/api/v1/site"), env);
      expect(siteRes.status).toBe(200);

      const adminRes = await worker.fetch(new Request("https://a3.example/admin/"), env);
      expect(adminRes.status).toBe(200);

      for (const path of ["/", "/post/hello-a3"]) {
        const res = await worker.fetch(new Request(`https://a3.example${path}`), env);
        const text = await res.text();
        assertNoSqlTableError(text, `A3 ${path}`);
        expect(res.status, `A3 ${path}`).toBe(200);
      }
    } finally {
      db.close();
      cleanupTempWorkspace(ws);
    }
  }, 60_000);
});

const ISOLATION_CASES = [
  "entries+comments",
  "entries+media",
  "entries+tags",
  "entries+categories",
  "entries+search",
  "entries+revisions",
  "entries+ai-summary",
  "entries+r2-mirror",
  "entries+analytics",
  "entries+importer",
  "moments",
  "friends",
] as const;

describe("Part B — Single Optional Plugin Isolation Matrix (isolated subprocesses)", () => {
  test("all 12 optional plugin topologies pass SSR + API + cross-table isolation checks", async () => {
    const workerScript = resolve(import.meta.dir, "isolation-worker.ts");
    const results = await Promise.all(
      ISOLATION_CASES.map(async (name) => {
        const proc = Bun.spawn(["bun", "run", workerScript, name], {
          cwd: RIN_ROOT,
          stdout: "pipe",
          stderr: "pipe",
        });
        const [exitCode, stdout, stderr] = await Promise.all([
          proc.exited,
          new Response(proc.stdout).text(),
          new Response(proc.stderr).text(),
        ]);
        return { name, exitCode, stdout, stderr };
      }),
    );
    const failures = results.filter((r) => r.exitCode !== 0);
    if (failures.length > 0) {
      const detail = failures
        .map((f) => `[${f.name}] exit=${f.exitCode}\n${f.stderr || f.stdout}`)
        .join("\n---\n");
      throw new Error(`Part B isolation failures (${failures.length}/12):\n${detail}`);
    }
    expect(results.length).toBe(12);
  }, 45_000);
});
