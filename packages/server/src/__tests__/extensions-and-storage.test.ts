import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createDb } from "@rin/db";
import { Hono } from "hono";
import { hashPassword } from "../crypto.ts";
import type { RinEnv, ServerEnv } from "../env.ts";
import { type CreateApiAppOptions, createApiApp } from "../index.ts";
import { invalidateCorsOriginsCache } from "../middleware/cors.ts";
import { buildS3Target, resolveR2Bucket } from "../storage.ts";
import { verifyTurnstileIfEnabled } from "../turnstile.ts";
import { createSqliteD1Mock } from "./d1-mock.ts";

async function createTestApp(extra?: {
  communityModules?: CreateApiAppOptions["communityModules"];
}) {
  invalidateCorsOriginsCache();
  const sqlite = new Database(":memory:");
  sqlite.exec(
    readFileSync(resolve(import.meta.dir, "../../../db/migrations/0000_init.sql"), "utf8"),
  );
  sqlite.exec(
    readFileSync(
      resolve(import.meta.dir, "../../../db/migrations/0002_entry_translation_order.sql"),
      "utf8",
    ),
  );

  const now = new Date().toISOString();
  const passwordHash = await hashPassword("admin123456");
  sqlite
    .prepare(
      "INSERT INTO users (id, username, display_name, password_hash, role, status, created_at, updated_at) VALUES (1, 'admin', 'Admin', ?, 'admin', 'active', ?, ?)",
    )
    .run(passwordHash, now, now);
  sqlite
    .prepare(
      "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES ('site.initialized', 'true', 1, ?)",
    )
    .run(now);

  const d1 = createSqliteD1Mock(sqlite);
  const env: RinEnv = { DB: d1, JWT_SECRET: "test-secret" };
  const app = createApiApp({ communityModules: extra?.communityModules });
  return { sqlite, d1, env, app };
}

async function loginAsAdmin(app: ReturnType<typeof createApiApp>, env: RinEnv) {
  const res = await app.fetch(
    new Request("http://localhost/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "admin123456", mode: "cookie" }),
    }),
    env,
  );
  expect(res.status).toBe(200);
  const cookie = res.headers.get("set-cookie") ?? "";
  return cookie.split(";")[0] ?? "";
}

describe("Dynamic R2 detection, S3 target builder, Profile, Turnstile, and Community Modules", () => {
  test("resolveR2Bucket detects preferred and arbitrary dashboard R2 bindings", () => {
    const fakeR2 = {
      get: async () => null,
      put: async () => null,
      delete: async () => {},
      head: async () => null,
      list: async () => ({ objects: [], truncated: false, delimitedPrefixes: [] }),
      createMultipartUpload: async () => ({}),
    };
    const fakeKv = { get: async () => null, put: async () => {}, delete: async () => {} };

    expect(
      resolveR2Bucket({ DB: {} as D1Database, ASSETS: fakeKv as unknown as Fetcher }),
    ).toBeNull();

    const preferred = resolveR2Bucket({
      DB: {} as D1Database,
      MEDIA_BUCKET: fakeR2 as unknown as R2Bucket,
    });
    expect(preferred?.bindingName).toBe("MEDIA_BUCKET");

    const customName = resolveR2Bucket({
      DB: {} as D1Database,
      CUSTOM_RIN_ASSETS: fakeR2 as unknown as R2Bucket,
    } as unknown as RinEnv);
    expect(customName?.bindingName).toBe("CUSTOM_RIN_ASSETS");
  });

  test("buildS3Target handles path-style, virtual-hosted, and /blob fallback", () => {
    const pathStyle = buildS3Target(
      {
        s3Endpoint: "https://minio.example.com/s3/",
        s3Bucket: "media",
        s3Region: "us-east-1",
        s3AccessHost: "",
        s3AccessKeyId: "ak",
        s3ForcePathStyle: true,
        s3SecretAccessKey: "sk",
      },
      "uploads/2026/a b.png",
    );
    expect(pathStyle.requestUrl).toBe("https://minio.example.com/s3/media/uploads/2026/a%20b.png");
    expect(pathStyle.publicUrl).toBe("/blob/uploads/2026/a%20b.png");

    const virtualHosted = buildS3Target(
      {
        s3Endpoint: "https://s3.example.com",
        s3Bucket: "rin-bucket",
        s3Region: "auto",
        s3AccessHost: "https://cdn.example.com/",
        s3AccessKeyId: "ak",
        s3ForcePathStyle: false,
        s3SecretAccessKey: "sk",
      },
      "uploads/pic.webp",
    );
    expect(virtualHosted.requestUrl).toBe("https://rin-bucket.s3.example.com/uploads/pic.webp");
    expect(virtualHosted.publicUrl).toBe("https://cdn.example.com/uploads/pic.webp");
  });

  test("PATCH /v1/auth/profile updates displayName, email, avatarUrl, and password", async () => {
    const { app, env } = await createTestApp();
    const cookie = await loginAsAdmin(app, env);

    const wrongPassRes = await app.fetch(
      new Request("http://localhost/v1/auth/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({
          currentPassword: "wrong-password",
          newPassword: "new-password-123",
        }),
      }),
      env,
    );
    expect(wrongPassRes.status).toBe(400);

    const okRes = await app.fetch(
      new Request("http://localhost/v1/auth/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({
          displayName: "Xeu Admin",
          email: "admin@example.com",
          avatarUrl: "/blob/uploads/avatar.png",
          currentPassword: "admin123456",
          newPassword: "new-password-123",
        }),
      }),
      env,
    );
    expect(okRes.status).toBe(200);
    const body = (await okRes.json()) as {
      user: { displayName: string; email: string | null; avatarUrl: string | null };
    };
    expect(body.user.displayName).toBe("Xeu Admin");
    expect(body.user.email).toBe("admin@example.com");
    expect(body.user.avatarUrl).toBe("/blob/uploads/avatar.png");

    const loginNewRes = await app.fetch(
      new Request("http://localhost/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "admin", password: "new-password-123", mode: "cookie" }),
      }),
      env,
    );
    expect(loginNewRes.status).toBe(200);
  });

  test("verifyTurnstileIfEnabled validates token when enabled and bypasses for admin", async () => {
    const { d1 } = await createTestApp();
    const db = createDb(d1);
    const now = new Date().toISOString();
    await d1
      .prepare(
        "INSERT OR REPLACE INTO site_settings (key, value_json, is_public, updated_at) VALUES ('turnstile.public', ?, 1, ?)",
      )
      .bind(JSON.stringify({ enabled: true, siteKey: "1x00000000000000000000AA" }), now)
      .run();
    await d1
      .prepare(
        "INSERT OR REPLACE INTO site_settings (key, value_json, is_public, updated_at) VALUES ('turnstile.secret', ?, 0, ?)",
      )
      .bind(JSON.stringify("secret-key"), now)
      .run();

    // Admin bypasses even without token
    await verifyTurnstileIfEnabled(db, "", undefined, true);

    // Missing token fails for guest
    await expect(verifyTurnstileIfEnabled(db, "", "1.2.3.4", false)).rejects.toThrow();

    // Mocked failure
    await expect(
      verifyTurnstileIfEnabled(
        db,
        "bad-token",
        "1.2.3.4",
        false,
        async () => new Response(JSON.stringify({ success: false }), { status: 200 }),
      ),
    ).rejects.toThrow();

    // Mocked success
    await verifyTurnstileIfEnabled(
      db,
      "good-token",
      "1.2.3.4",
      false,
      async () => new Response(JSON.stringify({ success: true }), { status: 200 }),
    );
  });

  test("community module routes mount under /v1/plugins/:id and respect module toggle", async () => {
    const { app, env } = await createTestApp({
      communityModules: [
        {
          manifest: {
            id: "guestbook",
            name: "Guestbook",
            description: "Community guestbook",
            defaultEnabled: true,
            slots: ["nav:primary"],
            navPath: "/guestbook",
            community: true,
          },
          createApiRoutes() {
            const sub = new Hono<ServerEnv>();
            sub.get("/ping", (c) => c.json({ pong: true }));
            return sub;
          },
        },
      ],
    });
    const cookie = await loginAsAdmin(app, env);

    const pingOk = await app.fetch(new Request("http://localhost/v1/plugins/guestbook/ping"), env);
    expect(pingOk.status).toBe(200);
    expect(await pingOk.json()).toEqual({ pong: true });

    const disableRes = await app.fetch(
      new Request("http://localhost/v1/admin/modules", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ modules: { guestbook: false } }),
      }),
      env,
    );
    expect(disableRes.status).toBe(200);

    const pingBlocked = await app.fetch(
      new Request("http://localhost/v1/plugins/guestbook/ping"),
      env,
    );
    expect(pingBlocked.status).toBe(403);
  });
});
