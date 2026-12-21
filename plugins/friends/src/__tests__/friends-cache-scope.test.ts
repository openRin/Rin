import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Router } from "@openrin/contracts/router";
import type { ServerEnv } from "@openrin/server";
import { handleAppError } from "@openrin/server/errors";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import { createAdminFriendsRoutes } from "../server/routes-admin.ts";

function setupFriendsFixture() {
  const sqlite = new Database(":memory:");
  for (const file of [
    "../../../../migrations/0000_init.sql",
    "../../../../migrations/0010_friends_rank_key.sql",
  ]) {
    sqlite.exec(readFileSync(resolve(import.meta.dir, file), "utf8"));
  }
  const now = new Date().toISOString();
  sqlite
    .prepare(
      "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES ('cache.epoch', '1', 0, ?)",
    )
    .run(now);
  const d1 = createSqliteD1Mock(sqlite) as unknown as D1Database;
  const app = new Router<ServerEnv>();
  app.onError(handleAppError);
  app.use("*", async (c, next) => {
    c.set("db" as never, d1 as never);
    c.set("rawDb" as never, d1 as never);
    c.set("user" as never, { id: 1, role: "admin", status: "active" } as never);
    await next();
  });
  app.route("/v1/admin/friends", createAdminFriendsRoutes());
  const execCtx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
  const req = (path: string, init?: RequestInit) =>
    app.fetch(new Request(`https://rin.example${path}`, init), { DB: d1 } as never, execCtx);
  const readEpoch = () => {
    const row = sqlite
      .prepare("SELECT value_json FROM site_settings WHERE key = 'cache.epoch'")
      .get() as { value_json: string } | null;
    return Number(row?.value_json ?? 0);
  };
  return { req, readEpoch };
}

describe("friends admin cache_epoch & cache scope gating", () => {
  test("skips cache_epoch bump and emits scope none for pending/rejected/404/0-row mutations", async () => {
    const { req, readEpoch } = setupFriendsFixture();

    // Create pending friend -> no bump
    const pendingRes = await req("/v1/admin/friends", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Pending Blog",
        siteUrl: "https://pending.example",
        avatarUrl: "https://pending.example/a.png",
        status: "pending",
      }),
    });
    expect(pendingRes.status).toBe(201);
    expect(pendingRes.headers.get("X-Rin-Cache-Scope")).toBe("none");
    const pending = (await pendingRes.json()) as { friend: { id: number }; cacheEpoch: number };
    expect(pending.cacheEpoch).toBe(0);
    expect(readEpoch()).toBe(1);

    // Patch pending -> pending -> no bump
    const patchPending = await req(`/v1/admin/friends/${pending.friend.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Pending Renamed" }),
    });
    expect(patchPending.status).toBe(200);
    expect(patchPending.headers.get("X-Rin-Cache-Scope")).toBe("none");
    expect(((await patchPending.json()) as { cacheEpoch: number }).cacheEpoch).toBe(0);
    expect(readEpoch()).toBe(1);

    // Patch/Delete 404 -> no bump
    expect(
      (
        await req("/v1/admin/friends/9999", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: "Missing" }),
        })
      ).status,
    ).toBe(404);
    expect((await req("/v1/admin/friends/9999", { method: "DELETE" })).status).toBe(404);
    expect(readEpoch()).toBe(1);

    // Batch reject pending -> no bump
    const batchReject = await req("/v1/admin/friends/batch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: [pending.friend.id], action: "reject" }),
    });
    expect(batchReject.status).toBe(200);
    expect(batchReject.headers.get("X-Rin-Cache-Scope")).toBe("none");
    expect(((await batchReject.json()) as { cacheEpoch: number }).cacheEpoch).toBe(0);
    expect(readEpoch()).toBe(1);

    // Batch approve -> bumps epoch & emits friends scope
    const batchApprove = await req("/v1/admin/friends/batch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: [pending.friend.id], action: "approve" }),
    });
    expect(batchApprove.status).toBe(200);
    expect(batchApprove.headers.get("X-Rin-Cache-Scope")).toBe("friends");
    expect(((await batchApprove.json()) as { cacheEpoch: number }).cacheEpoch).toBe(2);
    expect(readEpoch()).toBe(2);

    // Batch reject approved -> bumps epoch & emits friends scope
    const batchUnapprove = await req("/v1/admin/friends/batch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: [pending.friend.id], action: "reject" }),
    });
    expect(batchUnapprove.status).toBe(200);
    expect(batchUnapprove.headers.get("X-Rin-Cache-Scope")).toBe("friends");
    expect(readEpoch()).toBe(3);

    // Delete rejected friend -> no bump
    const delRes = await req(`/v1/admin/friends/${pending.friend.id}`, { method: "DELETE" });
    expect(delRes.status).toBe(200);
    expect(delRes.headers.get("X-Rin-Cache-Scope")).toBe("none");
    expect(readEpoch()).toBe(3);
  });
});
