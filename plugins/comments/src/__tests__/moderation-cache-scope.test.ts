import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Router } from "@openrin/contracts/router";
import type { ServerEnv } from "@openrin/server";
import { getCacheScope } from "@openrin/server/cache-scope";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import { createAdminCommentsRoutes } from "../server/routes-admin.ts";

describe("comments moderation cache scope and epoch skip", () => {
  test("pending->rejected and deleting pending skip cache_epoch bump and use cache scope none", async () => {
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
        "INSERT INTO entries (id, slug, type, status, listed, author_id, created_at, updated_at) VALUES (1, 'post-1', 'post', 'published', 1, 1, ?, ?)",
      )
      .run(now, now);
    sqlite
      .prepare(
        "INSERT INTO comments (id, entry_id, guest_name, content, status, created_at, updated_at) VALUES (10, 1, 'Guest', 'Spam', 'pending', ?, ?)",
      )
      .run(now, now);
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
    const epochAfterReject = sqlite
      .prepare("SELECT value_json FROM site_settings WHERE key = 'cache.epoch'")
      .get() as { value_json: string };
    expect(epochAfterReject.value_json).toBe("5");

    const delRes = await app.fetch(
      new Request("https://blog.example/10", { method: "DELETE" }),
      { DB: d1 } as never,
      execCtx,
    );
    expect(delRes.status).toBe(200);
    expect(getCacheScope(delRes.headers)).toBe("none");
    const epochAfterDelete = sqlite
      .prepare("SELECT value_json FROM site_settings WHERE key = 'cache.epoch'")
      .get() as { value_json: string };
    expect(epochAfterDelete.value_json).toBe("5");
  });
});
