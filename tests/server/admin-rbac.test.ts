import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type {
  AdminSettingsResponse,
  AuthTokenResponse,
  CreatePatResponse,
  ThemeMetadata,
  UsersListResponse,
} from "@openrin/contracts";
import { createApiApp, type RinEnv } from "@openrin/server";
import { createSqliteD1Mock } from "./d1-mock.ts";
import { TEST_BUILTIN_PLUGINS } from "./test-plugins.ts";

const TEST_THEMES: ThemeMetadata[] = [
  {
    id: "shiue",
    name: "Shiue",
    version: "1.0.0",
    description: "Masonry",
    settingsSchema: [
      { key: "accentColor", label: "Accent", type: "color", defaultValue: "#d61c59" },
    ],
  },
  {
    id: "classic",
    name: "Rin Classic",
    version: "1.0.0",
    description: "Cards",
    settingsSchema: [
      { key: "accentColor", label: "Accent", type: "color", defaultValue: "#fc466b" },
    ],
  },
];

async function bootstrapTestApp() {
  const sqlite = new Database(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  const initSql = readFileSync(resolve(import.meta.dir, "../../migrations/0000_init.sql"), "utf8");
  const momentsSql = readFileSync(
    resolve(import.meta.dir, "../../migrations/0001_moment_translations.sql"),
    "utf8",
  );
  sqlite.exec(initSql);
  sqlite.exec(momentsSql);
  sqlite.exec(
    readFileSync(
      resolve(import.meta.dir, "../../migrations/0002_entry_translation_order.sql"),
      "utf8",
    ),
  );
  sqlite.exec(
    readFileSync(resolve(import.meta.dir, "../../migrations/0005_media_variants.sql"), "utf8"),
  );

  const env: RinEnv = { DB: createSqliteD1Mock(sqlite) };
  const api = createApiApp({ plugins: TEST_BUILTIN_PLUGINS, themes: TEST_THEMES });

  const req = (path: string, init?: RequestInit) =>
    api.fetch(new Request(`https://rin.example${path}`, init), env);

  const setupRes = await req("/v1/setup", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      siteName: "Rin Test",
      defaultLocale: "en",
      username: "admin",
      password: "password123",
      mode: "token",
    }),
  });
  const setup = (await setupRes.json()) as AuthTokenResponse;
  return { req, adminToken: setup.accessToken! };
}

describe("@openrin/server RBAC, PATs, Settings, Modules, Themes, and CORS", () => {
  test("creates users, enforces 3-role RBAC, and protects last active admin", async () => {
    const { req, adminToken } = await bootstrapTestApp();
    const authHeader = { Authorization: `Bearer ${adminToken}` };

    // Create author user
    const createAuthorRes = await req("/v1/users", {
      method: "POST",
      headers: { ...authHeader, "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "writer1",
        password: "password123",
        role: "author",
      }),
    });
    expect(createAuthorRes.status).toBe(201);
    const { user: writer } = (await createAuthorRes.json()) as { user: { id: number } };

    // Cannot downgrade last admin
    const downgradeAdminRes = await req("/v1/users/1", {
      method: "PATCH",
      headers: { ...authHeader, "Content-Type": "application/json" },
      body: JSON.stringify({ role: "author" }),
    });
    expect(downgradeAdminRes.status).toBe(400);

    // Cannot delete self
    const selfDeleteRes = await req("/v1/users/1", {
      method: "DELETE",
      headers: authHeader,
    });
    expect(selfDeleteRes.status).toBe(400);

    // Author logs in and gets blocked from admin user list (403)
    const writerLogin = (await (
      await req("/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "writer1", password: "password123", mode: "token" }),
      })
    ).json()) as AuthTokenResponse;

    const forbiddenUsers = await req("/v1/users", {
      headers: { Authorization: `Bearer ${writerLogin.accessToken}` },
    });
    expect(forbiddenUsers.status).toBe(403);

    // Admin lists and deletes author
    const list = (await (
      await req("/v1/users", { headers: authHeader })
    ).json()) as UsersListResponse;
    expect(list.items).toHaveLength(2);

    const delRes = await req(`/v1/users/${writer.id}`, {
      method: "DELETE",
      headers: authHeader,
    });
    expect(delRes.status).toBe(200);
  });

  test("PAT creation authenticates requests and revokes cleanly", async () => {
    const { req, adminToken } = await bootstrapTestApp();
    const patRes = await req("/v1/tokens", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name: "CI Script" }),
    });
    expect(patRes.status).toBe(201);
    const { pat, token } = (await patRes.json()) as CreatePatResponse;
    expect(token.startsWith("rin_pat_")).toBe(true);

    const dupPatRes = await req("/v1/tokens", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
        "X-Rin-Locale": "zh-CN",
      },
      body: JSON.stringify({ name: "ci script" }),
    });
    expect(dupPatRes.status).toBe(409);
    const dupErr = (await dupPatRes.json()) as {
      error: { code: string; messageKey?: string; message: string };
    };
    expect(dupErr.error.code).toBe("CONFLICT");
    expect(dupErr.error.messageKey).toBe("tokens.nameExists");
    expect(dupErr.error.message).toBe("名称为“ci script”的访问令牌已存在");

    const meRes = await req("/v1/auth/me", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(meRes.status).toBe(200);
    const me = (await meRes.json()) as { authMode: string };
    expect(me.authMode).toBe("pat");

    const delRes = await req(`/v1/tokens/${pat.id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(delRes.status).toBe(200);

    const meAfter = await req("/v1/auth/me", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(meAfter.status).toBe(401);
  });

  test("settings preserve secrets, allow CORS origins, toggle modules, and switch themes safely", async () => {
    const { req, adminToken } = await bootstrapTestApp();
    const headers = {
      Authorization: `Bearer ${adminToken}`,
      "Content-Type": "application/json",
    };

    const patchRes = await req("/v1/admin/settings", {
      method: "PATCH",
      headers,
      body: JSON.stringify({
        siteName: "Updated Rin",
        corsOrigins: ["https://admin.rin.example"],
        sections: {
          oauthOidc: {
            providers: [
              {
                id: "github",
                preset: "github",
                name: "GitHub",
                enabled: true,
                clientId: "gh_id_123",
                clientSecret: "super-secret",
                authorizationUrl: "https://github.com/login/oauth/authorize",
                tokenUrl: "https://github.com/login/oauth/access_token",
                userinfoUrl: "https://api.github.com/user",
              },
            ],
          },
        },
      }),
    });
    expect(patchRes.status).toBe(200);
    const patchBody = (await patchRes.json()) as { cacheEpoch: number };
    expect(patchBody.cacheEpoch).toBe(2);

    // Check CORS preflight for configured origin vs unknown origin
    const allowedPreflight = await req("/v1/site", {
      method: "OPTIONS",
      headers: { Origin: "https://admin.rin.example" },
    });
    expect(allowedPreflight.status).toBe(204);
    expect(allowedPreflight.headers.get("Access-Control-Allow-Origin")).toBe(
      "https://admin.rin.example",
    );

    const deniedPreflight = await req("/v1/site", {
      method: "OPTIONS",
      headers: { Origin: "https://evil.example" },
    });
    expect(deniedPreflight.status).toBe(403);

    // Verify secret preserved when omitted in follow-up update and masked on GET
    await req("/v1/admin/settings", {
      method: "PATCH",
      headers,
      body: JSON.stringify({
        sections: {
          oauthOidc: {
            providers: [
              {
                id: "github",
                preset: "github",
                name: "GitHub",
                enabled: true,
                clientId: "gh_id_123",
                clientSecret: "",
                authorizationUrl: "https://github.com/login/oauth/authorize",
                tokenUrl: "https://github.com/login/oauth/access_token",
                userinfoUrl: "https://api.github.com/user",
              },
            ],
          },
        },
      }),
    });

    const settings = (await (
      await req("/v1/admin/settings", { headers: { Authorization: `Bearer ${adminToken}` } })
    ).json()) as AdminSettingsResponse;
    expect(
      (
        settings.sections.oauthOidc as {
          providers: Array<{ id: string; hasClientSecret: boolean }>;
        }
      ).providers[0]?.hasClientSecret,
    ).toBe(true);
    expect(settings.corsOrigins).toEqual(["https://admin.rin.example"]);

    // Switch theme with malicious hex color -> falls back to default #fc466b
    const themeRes = await req("/v1/admin/theme", {
      method: "PATCH",
      headers,
      body: JSON.stringify({
        activeThemeId: "classic",
        themeSettings: { accentColor: "red; } body { display: none" },
      }),
    });
    expect(themeRes.status).toBe(200);
    const themeBody = (await themeRes.json()) as {
      activeThemeId: string;
      themeSettings: Record<string, unknown>;
    };
    expect(themeBody.activeThemeId).toBe("classic");
    expect(themeBody.themeSettings.accentColor).toBe("#fc466b");

    // Toggle modules
    const modRes = await req("/v1/admin/modules", {
      method: "PATCH",
      headers,
      body: JSON.stringify({ modules: { comments: false, "ai-summary": true } }),
    });
    expect(modRes.status).toBe(200);
    const modBody = (await modRes.json()) as { modules: Record<string, boolean> };
    expect(modBody.modules.comments).toBe(false);
    expect(modBody.modules["ai-summary"]).toBe(true);
  });
});
