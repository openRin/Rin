import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type {
  AuthMeResponse,
  AuthTokenResponse,
  HealthResponse,
  SetupStatusResponse,
} from "@openrin/contracts";
import { hashPassword, signAccessToken, verifyAccessToken, verifyPassword } from "../crypto.ts";
import { createApiApp, type RinEnv } from "../index.ts";
import { createSqliteD1Mock } from "./d1-mock.ts";
import { TEST_BUILTIN_PLUGINS } from "./test-plugins.ts";

function setupTestServer() {
  const sqlite = new Database(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  const initSql = readFileSync(
    resolve(import.meta.dir, "../../../../node_modules/@openrin/db/migrations/0000_init.sql"),
    "utf8",
  );
  const momentsSql = readFileSync(
    resolve(
      import.meta.dir,
      "../../../../node_modules/@openrin/db/migrations/0001_moment_translations.sql",
    ),
    "utf8",
  );
  sqlite.exec(initSql);
  sqlite.exec(momentsSql);
  sqlite.exec(
    readFileSync(
      resolve(
        import.meta.dir,
        "../../../../node_modules/@openrin/db/migrations/0002_entry_translation_order.sql",
      ),
      "utf8",
    ),
  );

  const env: RinEnv = {
    DB: createSqliteD1Mock(sqlite),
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

  const request = (path: string, init?: RequestInit) =>
    api.fetch(new Request(`https://rin.example${path}`, init), env);

  return { sqlite, env, api, request };
}

describe("@openrin/server", () => {
  test("WebCrypto PBKDF2 password and HMAC token roundtrip", async () => {
    const hash = await hashPassword("super-secret-pass");
    expect(await verifyPassword("super-secret-pass", hash)).toBe(true);
    expect(await verifyPassword("wrong-pass", hash)).toBe(false);

    const token = await signAccessToken(
      { sub: 1, sid: "sess-1" },
      "a-very-long-signing-secret",
      60,
    );
    const decoded = await verifyAccessToken(token, "a-very-long-signing-secret");
    expect(decoded?.sub).toBe(1);
    expect(decoded?.sid).toBe("sess-1");
    expect(await verifyAccessToken(token, "wrong-secret")).toBeNull();
  });

  test("health, first-boot setup, token login, /me, refresh, and logout revocation flow", async () => {
    const { request } = setupTestServer();

    const healthRes = await request("/v1/health");
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as HealthResponse;
    expect(health.ok).toBe(true);
    expect(health.initialized).toBe(false);

    const statusBefore = (await (await request("/v1/setup/status")).json()) as SetupStatusResponse;
    expect(statusBefore.initialized).toBe(false);

    const setupRes = await request("/v1/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        siteName: "Rin Test",
        siteDescription: "Edge blog",
        defaultLocale: "en",
        username: "admin",
        password: "password123",
        mode: "token",
      }),
    });
    expect(setupRes.status).toBe(201);
    const setupBody = (await setupRes.json()) as AuthTokenResponse;
    expect(setupBody.user.role).toBe("admin");
    expect(setupBody.accessToken).toBeDefined();
    expect(setupBody.refreshToken).toBeDefined();

    // Second setup attempt must reject with 409 CONFLICT
    const duplicateSetup = await request("/v1/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        siteName: "Hack",
        defaultLocale: "en",
        username: "hacker",
        password: "password123",
      }),
    });
    expect(duplicateSetup.status).toBe(409);

    // Bearer token authenticates /v1/auth/me
    const meRes = await request("/v1/auth/me", {
      headers: { Authorization: `Bearer ${setupBody.accessToken}` },
    });
    expect(meRes.status).toBe(200);
    const me = (await meRes.json()) as AuthMeResponse;
    expect(me.user.username).toBe("admin");
    expect(me.authMode).toBe("bearer");

    // Refresh issues new tokens
    const refreshRes = await request("/v1/auth/refresh", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refreshToken: setupBody.refreshToken }),
    });
    expect(refreshRes.status).toBe(200);
    const refreshed = (await refreshRes.json()) as AuthTokenResponse;
    expect(refreshed.accessToken).toBeDefined();

    // Logout revokes the D1 session immediately
    const logoutRes = await request("/v1/auth/logout", {
      method: "POST",
      headers: { Authorization: `Bearer ${refreshed.accessToken}` },
    });
    expect(logoutRes.status).toBe(200);

    const meAfterLogout = await request("/v1/auth/me", {
      headers: { Authorization: `Bearer ${refreshed.accessToken}` },
    });
    expect(meAfterLogout.status).toBe(401);
  });

  test("cookie login mode sets HttpOnly session cookie and respects RIN_DISABLE_EMBEDDED_ADMIN", async () => {
    const { api, env } = setupTestServer();
    env.RIN_DISABLE_EMBEDDED_ADMIN = "true";

    await api.fetch(
      new Request("https://rin.example/v1/setup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          siteName: "Detached Site",
          defaultLocale: "zh-CN",
          username: "owner",
          password: "password123",
          mode: "cookie",
        }),
      }),
      env,
    );

    const loginRes = await api.fetch(
      new Request("https://rin.example/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: "owner",
          password: "password123",
          mode: "cookie",
        }),
      }),
      env,
    );
    expect(loginRes.status).toBe(200);
    const setCookieHeader = loginRes.headers.get("Set-Cookie") ?? "";
    expect(setCookieHeader).toContain("rin_session=");
    expect(setCookieHeader).toContain("HttpOnly");

    const cookiePair = setCookieHeader.split(";")[0]!;
    const meRes = await api.fetch(
      new Request("https://rin.example/v1/auth/me", {
        headers: { Cookie: cookiePair },
      }),
      env,
    );
    expect(meRes.status).toBe(200);

    const status = (await (
      await api.fetch(new Request("https://rin.example/v1/setup/status"), env)
    ).json()) as SetupStatusResponse;
    expect(status.embeddedAdminEnabled).toBe(false);
  });
});
