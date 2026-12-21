import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Router } from "@openrin/contracts/router";
import type { ServerEnv } from "@openrin/server";
import { handleAppError } from "@openrin/server/errors";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import { createMomentsRoutes } from "../server/moments.ts";

function setupMomentsFixture() {
  const sqlite = new Database(":memory:");
  for (const file of [
    "../../../../migrations/0000_init.sql",
    "../../../../migrations/0001_moment_translations.sql",
  ]) {
    sqlite.exec(readFileSync(resolve(import.meta.dir, file), "utf8"));
  }
  const now = new Date().toISOString();
  sqlite
    .prepare(
      "INSERT INTO users (id, username, display_name, password_hash, role, status, created_at, updated_at) VALUES (1, 'admin', 'Admin', 'hash', 'admin', 'active', ?, ?)",
    )
    .run(now, now);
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
    c.set(
      "user" as never,
      { id: 1, role: "admin", status: "active", displayName: "Admin" } as never,
    );
    await next();
  });
  app.route("/v1/moments", createMomentsRoutes());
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

describe("moments cache_epoch gating and public Cache-Control", () => {
  test("GET /v1/moments emits Cache-Control header and no-op/0-row/404 mutations skip epoch bumps", async () => {
    const { req, readEpoch } = setupMomentsFixture();

    const listRes = await req("/v1/moments");
    expect(listRes.status).toBe(200);
    expect(listRes.headers.get("Cache-Control")).toContain("s-maxage=");

    // Batch delete 0 rows -> no epoch bump & scope none
    const emptyBatch = await req("/v1/moments/batch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: [9999], action: "delete" }),
    });
    expect(emptyBatch.status).toBe(200);
    expect(emptyBatch.headers.get("X-Rin-Cache-Scope")).toBe("none");
    expect(((await emptyBatch.json()) as { cacheEpoch: number }).cacheEpoch).toBe(0);
    expect(readEpoch()).toBe(1);

    // Delete 404 -> no epoch bump
    expect((await req("/v1/moments/9999", { method: "DELETE" })).status).toBe(404);
    expect(readEpoch()).toBe(1);

    // Create moment -> bumps epoch
    const createdRes = await req("/v1/moments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ contentMd: "Hello moment", media: [] }),
    });
    expect(createdRes.status).toBe(201);
    const created = (await createdRes.json()) as { moment: { id: number }; cacheEpoch: number };
    expect(created.cacheEpoch).toBe(2);
    expect(readEpoch()).toBe(2);

    // Unchanged PATCH -> skips DB write/epoch bump & emits scope none
    const noopPatch = await req(`/v1/moments/${created.moment.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ contentMd: "Hello moment", media: [] }),
    });
    expect(noopPatch.status).toBe(200);
    expect(noopPatch.headers.get("X-Rin-Cache-Scope")).toBe("none");
    expect(((await noopPatch.json()) as { cacheEpoch: number }).cacheEpoch).toBe(0);
    expect(readEpoch()).toBe(2);
  });
});
