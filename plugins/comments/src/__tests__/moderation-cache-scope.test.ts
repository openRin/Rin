import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { registerBlogPermissions } from "@openrin/blog-core/rbac";
import { Router } from "@openrin/contracts/router";
import type { ServerEnv } from "@openrin/server";
import { getCacheScope } from "@openrin/server/cache-scope";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import { createAdminCommentsRoutes } from "../server/routes-admin.ts";

registerBlogPermissions();

function createTestAppAndDb() {
  const sqlite = new Database(":memory:");
  sqlite.exec(
    readFileSync(resolve(import.meta.dir, "../../../../migrations/0000_init.sql"), "utf8"),
  );
  const now = new Date().toISOString();
  sqlite
    .prepare(
      "INSERT INTO users (id, username, display_name, password_hash, role, status, created_at, updated_at) VALUES (1, 'admin', 'Admin', 'hash', 'admin', 'active', ?, ?)",
    )
    .run(now, now);
  sqlite
    .prepare(
      "INSERT INTO entries (id, slug, type, status, listed, author_id, created_at, updated_at) VALUES (1, 'post-1', 'post', 'published', 1, 1, ?, ?), (2, 'post-2', 'post', 'published', 1, 1, ?, ?)",
    )
    .run(now, now, now, now);
  sqlite
    .prepare(
      "INSERT INTO site_settings (key, value_json, is_public) VALUES ('cache.epoch', '5', 1)",
    )
    .run();
  const d1 = createSqliteD1Mock(sqlite);

  const app = new Router<ServerEnv>();
  app.use("*", async (c, next) => {
    c.set("rawDb", d1);
    c.set("db", d1 as never);
    c.set("user", {
      id: 1,
      username: "admin",
      displayName: "Admin",
      avatarUrl: null,
      role: "admin",
      status: "active",
    } as never);
    await next();
  });
  app.route("/", createAdminCommentsRoutes());
  const execCtx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
  const readEpoch = () =>
    Number(
      (
        sqlite.prepare("SELECT value_json FROM site_settings WHERE key = 'cache.epoch'").get() as {
          value_json: string;
        }
      ).value_json,
    );

  return { sqlite, d1, app, execCtx, now, readEpoch };
}

describe("comments moderation cache scope and epoch skip", () => {
  test("pending->rejected and deleting pending skip cache_epoch bump and use cache scope none", async () => {
    const { sqlite, d1, app, execCtx, now, readEpoch } = createTestAppAndDb();
    sqlite
      .prepare(
        "INSERT INTO comments (id, entry_id, guest_name, content, status, created_at, updated_at) VALUES (10, 1, 'Guest', 'Spam', 'pending', ?, ?)",
      )
      .run(now, now);

    const patchRes = await app.fetch(
      new Request("https://blog.example/10", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "rejected" }),
      }),
      { DB: d1 } as never,
      execCtx,
    );
    expect(patchRes.status).toBe(200);
    expect(getCacheScope(patchRes.headers)).toBe("none");
    expect(readEpoch()).toBe(5);

    const delRes = await app.fetch(
      new Request("https://blog.example/10", { method: "DELETE" }),
      { DB: d1 } as never,
      execCtx,
    );
    expect(delRes.status).toBe(200);
    expect(getCacheScope(delRes.headers)).toBe("none");
    expect(readEpoch()).toBe(5);
  });

  test("POST /batch skips cache_epoch bump and emits scope none when no approved comments change", async () => {
    const { sqlite, d1, app, execCtx, now, readEpoch } = createTestAppAndDb();
    sqlite
      .prepare(
        "INSERT INTO comments (id, entry_id, guest_name, content, status, created_at, updated_at) VALUES " +
          "(10, 1, 'Guest', 'Pending 1', 'pending', ?, ?), " +
          "(11, 2, 'Guest', 'Rejected 1', 'rejected', ?, ?), " +
          "(12, 1, 'Guest', 'Approved 1', 'approved', ?, ?)",
      )
      .run(now, now, now, now, now, now);

    // 1. Non-existent IDs
    const emptyRes = await app.fetch(
      new Request("https://blog.example/batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: [999], action: "delete" }),
      }),
      { DB: d1 } as never,
      execCtx,
    );
    expect(emptyRes.status).toBe(200);
    expect(getCacheScope(emptyRes.headers)).toBe("none");
    expect(await emptyRes.json()).toMatchObject({ ok: true, affectedCount: 0, cacheEpoch: 0 });
    expect(readEpoch()).toBe(5);

    // 2. Rejecting pending/rejected comments
    const rejectNonPublicRes = await app.fetch(
      new Request("https://blog.example/batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: [10, 11], action: "reject" }),
      }),
      { DB: d1 } as never,
      execCtx,
    );
    expect(rejectNonPublicRes.status).toBe(200);
    expect(getCacheScope(rejectNonPublicRes.headers)).toBe("none");
    expect(await rejectNonPublicRes.json()).toMatchObject({
      ok: true,
      affectedCount: 2,
      cacheEpoch: 0,
    });
    expect(readEpoch()).toBe(5);

    // 3. Approving an already-approved comment
    const approveAlreadyRes = await app.fetch(
      new Request("https://blog.example/batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: [12], action: "approve" }),
      }),
      { DB: d1 } as never,
      execCtx,
    );
    expect(approveAlreadyRes.status).toBe(200);
    expect(getCacheScope(approveAlreadyRes.headers)).toBe("none");
    expect(await approveAlreadyRes.json()).toMatchObject({
      ok: true,
      affectedCount: 1,
      cacheEpoch: 0,
    });
    expect(readEpoch()).toBe(5);

    // 4. Deleting pending/rejected comments
    const deleteNonPublicRes = await app.fetch(
      new Request("https://blog.example/batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: [10, 11], action: "delete" }),
      }),
      { DB: d1 } as never,
      execCtx,
    );
    expect(deleteNonPublicRes.status).toBe(200);
    expect(getCacheScope(deleteNonPublicRes.headers)).toBe("none");
    expect(await deleteNonPublicRes.json()).toMatchObject({
      ok: true,
      affectedCount: 2,
      cacheEpoch: 0,
    });
    expect(readEpoch()).toBe(5);
  });

  test("POST /batch bumps cache_epoch and scopes only entries with public comment changes", async () => {
    const { sqlite, d1, app, execCtx, now, readEpoch } = createTestAppAndDb();
    sqlite
      .prepare(
        "INSERT INTO comments (id, entry_id, guest_name, content, status, created_at, updated_at) VALUES " +
          "(20, 1, 'Guest', 'Pending on 1', 'pending', ?, ?), " +
          "(21, 2, 'Guest', 'Already approved on 2', 'approved', ?, ?)",
      )
      .run(now, now, now, now);

    // Approve [20 (pending, entry 1), 21 (approved, entry 2)] -> only entry 1 changed public output
    const approveRes = await app.fetch(
      new Request("https://blog.example/batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: [20, 21], action: "approve" }),
      }),
      { DB: d1 } as never,
      execCtx,
    );
    expect(approveRes.status).toBe(200);
    expect(getCacheScope(approveRes.headers)).toBe("comment:1");
    expect(await approveRes.json()).toMatchObject({ ok: true, affectedCount: 2, cacheEpoch: 6 });
    expect(readEpoch()).toBe(6);

    // Reject [20 (approved, entry 1)] -> bumps epoch and scopes comment:1
    const rejectRes = await app.fetch(
      new Request("https://blog.example/batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: [20], action: "reject" }),
      }),
      { DB: d1 } as never,
      execCtx,
    );
    expect(rejectRes.status).toBe(200);
    expect(getCacheScope(rejectRes.headers)).toBe("comment:1");
    expect(await rejectRes.json()).toMatchObject({ ok: true, affectedCount: 1, cacheEpoch: 7 });
    expect(readEpoch()).toBe(7);

    // Delete [20 (rejected, entry 1), 21 (approved, entry 2)] -> only entry 2 changed public output
    const deleteRes = await app.fetch(
      new Request("https://blog.example/batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: [20, 21], action: "delete" }),
      }),
      { DB: d1 } as never,
      execCtx,
    );
    expect(deleteRes.status).toBe(200);
    expect(getCacheScope(deleteRes.headers)).toBe("comment:2");
    expect(await deleteRes.json()).toMatchObject({ ok: true, affectedCount: 2, cacheEpoch: 8 });
    expect(readEpoch()).toBe(8);
  });

  test("POST / skips cache_epoch bump for pending/rejected comments and bumps for approved", async () => {
    const { d1, app, execCtx, readEpoch } = createTestAppAndDb();

    const pendingRes = await app.fetch(
      new Request("https://blog.example/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entryId: 1, content: "Pending note", status: "pending" }),
      }),
      { DB: d1 } as never,
      execCtx,
    );
    expect(pendingRes.status).toBe(201);
    expect(getCacheScope(pendingRes.headers)).toBe("none");
    expect(await pendingRes.json()).toMatchObject({ cacheEpoch: 0 });
    expect(readEpoch()).toBe(5);

    const rejectedRes = await app.fetch(
      new Request("https://blog.example/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entryId: 1, content: "Rejected note", status: "rejected" }),
      }),
      { DB: d1 } as never,
      execCtx,
    );
    expect(rejectedRes.status).toBe(201);
    expect(getCacheScope(rejectedRes.headers)).toBe("none");
    expect(await rejectedRes.json()).toMatchObject({ cacheEpoch: 0 });
    expect(readEpoch()).toBe(5);

    const approvedRes = await app.fetch(
      new Request("https://blog.example/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entryId: 1, content: "Approved note", status: "approved" }),
      }),
      { DB: d1 } as never,
      execCtx,
    );
    expect(approvedRes.status).toBe(201);
    expect(getCacheScope(approvedRes.headers)).toBe("comment:1");
    expect(await approvedRes.json()).toMatchObject({ cacheEpoch: 6 });
    expect(readEpoch()).toBe(6);
  });
});
