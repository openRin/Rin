import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { RinEnv } from "@openrin/server";
import { createApiApp } from "@openrin/server";
import { hashPassword } from "@openrin/server/crypto";
import { createPublicAnalyticsApp } from "../../plugins/analytics/src/server/routes-public.ts";
import { createSqliteD1Mock } from "./d1-mock.ts";
import { TEST_BUILTIN_PLUGINS } from "./test-plugins.ts";

async function setupServerTestEnv() {
  const sqlite = new Database(":memory:");
  sqlite.exec(readFileSync(resolve(import.meta.dir, "../../migrations/0000_init.sql"), "utf8"));
  sqlite.exec(
    readFileSync(
      resolve(import.meta.dir, "../../migrations/0002_entry_translation_order.sql"),
      "utf8",
    ),
  );
  sqlite.exec(
    readFileSync(resolve(import.meta.dir, "../../migrations/0005_media_variants.sql"), "utf8"),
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
      "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 1, ?)",
    )
    .run("site.initialized", "true", now);

  sqlite
    .prepare(
      "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 1, ?)",
    )
    .run("modules.states", JSON.stringify({ analytics: true }), now);

  sqlite
    .prepare(
      "INSERT INTO entries (id, slug, type, status, author_id, created_at, updated_at, published_at) VALUES (1, 'hello', 'post', 'published', 1, ?, ?, ?)",
    )
    .run(now, now, now);

  sqlite
    .prepare(
      "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 0, ?)",
    )
    .run(
      "oauth.github",
      JSON.stringify({ enabled: true, clientId: "gh_id", clientSecret: "gh_secret_keep" }),
      now,
    );
  sqlite
    .prepare(
      "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 0, ?)",
    )
    .run(
      "storage.s3",
      JSON.stringify({
        s3Endpoint: "https://s3.example.com",
        s3Bucket: "rin",
        s3Region: "auto",
        s3AccessHost: "",
        s3AccessKeyId: "ak",
        s3ForcePathStyle: false,
        s3SecretAccessKey: "s3_secret_keep",
      }),
      now,
    );
  sqlite
    .prepare(
      "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 0, ?)",
    )
    .run(
      "ai.config",
      JSON.stringify({
        apiUrl: "https://api.openai.com/v1",
        model: "gpt-4o-mini",
        prompt: "Summarize",
        apiKey: "ai_secret_keep",
      }),
      now,
    );
  sqlite
    .prepare(
      "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 0, ?)",
    )
    .run(
      "webhook.config",
      JSON.stringify({ url: "https://hook.example.com", secret: "wh_secret_keep" }),
      now,
    );

  const rawD1 = createSqliteD1Mock(sqlite);
  let rttCount = 0;

  const origPrepare = rawD1.prepare.bind(rawD1);
  const origExec = rawD1.exec.bind(rawD1);

  const countingD1 = {
    prepare(query: string) {
      const stmt = origPrepare(query);
      const wrapStmt = (s: D1PreparedStatement): D1PreparedStatement =>
        ({
          bind(...values: unknown[]) {
            return wrapStmt(s.bind(...values));
          },
          first(colName?: string) {
            rttCount += 1;
            return colName !== undefined ? s.first(colName) : s.first();
          },
          all() {
            rttCount += 1;
            return s.all();
          },
          raw(options?: { columnNames?: boolean }) {
            rttCount += 1;
            return options !== undefined
              ? (s.raw as (opts: { columnNames?: boolean }) => Promise<unknown[]>)(options)
              : s.raw();
          },
          run() {
            rttCount += 1;
            return s.run();
          },
        }) as D1PreparedStatement;
      return wrapStmt(stmt);
    },
    async batch(stmts: D1PreparedStatement[]) {
      rttCount += 1;
      // Execute against raw sqlite directly via origPrepare-compatible mock:
      const results = [];
      for (const s of stmts) {
        results.push(await s.all());
      }
      // Subtract the inner s.all() increments so batch counts as 1 RTT
      rttCount -= stmts.length;
      return results;
    },
    async exec(query: string) {
      rttCount += 1;
      return origExec(query);
    },
    withSession(constraintOrBookmark?: string) {
      const session = rawD1.withSession(constraintOrBookmark);
      return {
        prepare: countingD1.prepare,
        batch: countingD1.batch,
        getBookmark: () => session.getBookmark(),
      };
    },
    dump: () => rawD1.dump(),
  } as unknown as D1Database;

  const env = { DB: countingD1 } as unknown as RinEnv;
  const app = createApiApp({
    plugins: TEST_BUILTIN_PLUGINS,
    themes: [
      {
        id: "classic",
        name: "Classic",
        description: "Classic theme",
        version: "1.0.0",
        settingsSchema: [],
      },
    ],
  });

  const resetRtt = () => {
    rttCount = 0;
  };
  const getRtt = () => rttCount;

  const loginRes = await app.fetch(
    new Request("https://rin.example/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "admin123456", mode: "token" }),
    }),
    env,
  );
  const loginBody = (await loginRes.json()) as { accessToken: string };

  return {
    sqlite,
    env,
    app,
    loginRes,
    token: loginBody.accessToken,
    resetRtt,
    getRtt,
  };
}

describe("Server-Timing headers and admin settings D1 RTT optimization", () => {
  test("emits Server-Timing and Timing-Allow-Origin across public, auth, error, and analytics routes", async () => {
    const { app, env, loginRes } = await setupServerTestEnv();

    expect(loginRes.headers.get("Timing-Allow-Origin")).toBe("*");
    const loginTiming = loginRes.headers.get("Server-Timing") ?? "";
    expect(loginTiming).toContain("kdf_verify;dur=");
    expect(loginTiming).toContain("token_sign;dur=");
    expect(loginTiming).toContain("total;dur=");

    const healthRes = await app.fetch(new Request("https://rin.example/v1/health"), env);
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers.get("Timing-Allow-Origin")).toBe("*");
    const healthTiming = healthRes.headers.get("Server-Timing") ?? "";
    expect(healthTiming).toContain("cors;dur=");
    expect(healthTiming).toContain("auth;dur=");
    expect(healthTiming).toContain("handler;dur=");
    expect(healthTiming).toContain("d1;dur=");
    expect(healthTiming).toContain("total;dur=");

    const siteRes = await app.fetch(new Request("https://rin.example/v1/site"), env);
    expect(siteRes.status).toBe(200);
    expect(siteRes.headers.get("Server-Timing")).toContain("total;dur=");

    const unauthRes = await app.fetch(new Request("https://rin.example/v1/admin/settings"), env);
    expect(unauthRes.status).toBe(401);
    expect(unauthRes.headers.get("Server-Timing")).toContain("total;dur=");
    expect(unauthRes.headers.get("Timing-Allow-Origin")).toBe("*");

    const notFoundRes = await app.fetch(new Request("https://rin.example/v1/does-not-exist"), env);
    expect(notFoundRes.status).toBe(404);
    expect(notFoundRes.headers.get("Server-Timing")).toContain("total;dur=");

    const analyticsApp = createPublicAnalyticsApp();
    const visitRes = await analyticsApp.fetch(
      new Request("https://rin.example/api/v1/analytics/visit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entryId: 1 }),
      }),
      env,
    );
    expect(visitRes.status).toBe(200);
    const visitTiming = visitRes.headers.get("Server-Timing") ?? "";
    expect(visitTiming).toContain("d1_read;dur=");
    expect(visitTiming).toContain("visitor_hash;dur=");
    expect(visitTiming).toContain("hll;dur=");
    expect(visitTiming).toContain("total;dur=");

    const statsRes = await analyticsApp.fetch(
      new Request("https://rin.example/api/v1/analytics/stats/1"),
      env,
    );
    expect(statsRes.status).toBe(200);
    expect(statsRes.headers.get("Server-Timing")).toContain("d1_read;dur=");
  });

  test("GET /v1/admin/settings uses <= 2 D1 RTTs", async () => {
    const { app, env, token, resetRtt, getRtt } = await setupServerTestEnv();
    resetRtt();

    const res = await app.fetch(
      new Request("https://rin.example/v1/admin/settings", {
        headers: { Authorization: `Bearer ${token}` },
      }),
      env,
    );
    expect(res.status).toBe(200);
    expect(getRtt()).toBeLessThanOrEqual(2);
    expect(res.headers.get("Server-Timing")).toContain("settings_read;dur=");
  });

  test("PATCH /v1/admin/settings full payload uses <= 3 D1 RTTs, preserves secrets, and bumps cacheEpoch", async () => {
    const { app, env, sqlite, token, resetRtt, getRtt } = await setupServerTestEnv();
    resetRtt();

    const res = await app.fetch(
      new Request("https://rin.example/v1/admin/settings", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          siteName: "Rin Fast",
          siteDescription: "Updated",
          siteAvatar: "https://example.com/a.png",
          pageSize: 15,
          i18n: {
            defaultLocale: "zh-CN",
            enabledLocales: ["zh-CN", "en"],
            showUntranslatedInList: true,
          },
          corsOrigins: ["https://admin.example.com"],
          sections: {
            oauthOidc: {
              providers: [
                {
                  id: "github",
                  preset: "github",
                  name: "GitHub",
                  enabled: true,
                  clientId: "gh_id_2",
                  clientSecret: "",
                  authorizationUrl: "https://github.com/login/oauth/authorize",
                  tokenUrl: "https://github.com/login/oauth/access_token",
                  userinfoUrl: "https://api.github.com/user",
                },
              ],
            },
            storage: {
              s3Endpoint: "https://s3.example.com",
              s3Bucket: "rin",
              s3Region: "auto",
              s3AccessHost: "",
              s3AccessKeyId: "ak2",
              s3ForcePathStyle: true,
              s3SecretAccessKey: "",
            },
            ai: {
              apiUrl: "https://api.openai.com/v1",
              model: "gpt-4o",
              prompt: "Summarize",
              apiKey: "",
            },
            webhook: { url: "https://hook.example.com/v2", secret: "" },
            comments: { requireApproval: true },
            friends: { autoAccept: true },
          },
        }),
      }),
      env,
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; cacheEpoch: number };
    expect(body.ok).toBe(true);
    expect(body.cacheEpoch).toBe(2);
    expect(getRtt()).toBeLessThanOrEqual(3);

    const timing = res.headers.get("Server-Timing") ?? "";
    expect(timing).toContain("cors;dur=");
    expect(timing).toContain("auth;dur=");
    expect(timing).not.toContain("settings_read;dur=");
    expect(timing).toContain("settings_write;dur=");
    expect(timing).toContain("handler;dur=");
    expect(timing).toContain("total;dur=");

    const oidc = sqlite
      .prepare("SELECT value_json FROM site_settings WHERE key = 'oauth.oidc.providers'")
      .get() as { value_json: string };
    expect(JSON.parse(oidc.value_json).providers[0].clientId).toBe("gh_id_2");
    expect(JSON.parse(oidc.value_json).providers[0].clientSecret).toBe("gh_secret_keep");

    const s3 = sqlite
      .prepare("SELECT value_json FROM site_settings WHERE key = 'storage.s3'")
      .get() as { value_json: string };
    expect(JSON.parse(s3.value_json).s3SecretAccessKey).toBe("s3_secret_keep");

    const ai = sqlite
      .prepare("SELECT value_json FROM site_settings WHERE key = 'ai.config'")
      .get() as { value_json: string };
    expect(JSON.parse(ai.value_json).apiKey).toBe("ai_secret_keep");

    const wh = sqlite
      .prepare("SELECT value_json FROM site_settings WHERE key = 'webhook.config'")
      .get() as { value_json: string };
    expect(JSON.parse(wh.value_json).url).toBe("https://hook.example.com/v2");
    expect(JSON.parse(wh.value_json).secret).toBe("wh_secret_keep");
  });

  test("PATCH /v1/admin/settings partial non-secret payload uses <= 3 D1 RTTs and PATCH /v1/admin/theme uses <= 2 D1 RTTs", async () => {
    const { app, env, token, resetRtt, getRtt } = await setupServerTestEnv();

    resetRtt();
    const partialRes = await app.fetch(
      new Request("https://rin.example/v1/admin/settings", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ siteName: "Rin Partial" }),
      }),
      env,
    );
    expect(partialRes.status).toBe(200);
    expect(getRtt()).toBeLessThanOrEqual(3);

    resetRtt();
    const themeRes = await app.fetch(
      new Request("https://rin.example/v1/admin/theme", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ activeThemeId: "classic", themeSettings: {} }),
      }),
      env,
    );
    expect(themeRes.status).toBe(200);
    expect(getRtt()).toBeLessThanOrEqual(2);
  });

  test("d1SessionMiddleware opens first-unconstrained on GET and propagates bookmarks on mutations", async () => {
    const sqlite = new Database(":memory:");
    sqlite.exec(readFileSync(resolve(import.meta.dir, "../../migrations/0000_init.sql"), "utf8"));
    sqlite.exec(
      readFileSync(
        resolve(import.meta.dir, "../../migrations/0002_entry_translation_order.sql"),
        "utf8",
      ),
    );
    sqlite.exec(
      readFileSync(resolve(import.meta.dir, "../../migrations/0005_media_variants.sql"), "utf8"),
    );
    const rawD1 = createSqliteD1Mock(sqlite);
    const sessionCalls: Array<string | undefined> = [];

    const trackedD1 = {
      ...rawD1,
      withSession(constraintOrBookmark?: string) {
        sessionCalls.push(constraintOrBookmark);
        return rawD1.withSession(constraintOrBookmark);
      },
    } as unknown as D1Database;

    const app = createApiApp({ plugins: TEST_BUILTIN_PLUGINS });
    const env = { DB: trackedD1 } as unknown as RinEnv;

    const setupRes = await app.fetch(
      new Request("https://rin.example/v1/setup", {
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
      }),
      env,
    );
    expect(setupRes.status).toBe(201);
    expect(sessionCalls[0]).toBe("first-unconstrained");
    expect(setupRes.headers.get("X-D1-Bookmark")).toBe("mock-bookmark");
    const setupCookies = setupRes.headers.getSetCookie();
    expect(setupCookies.some((c) => c.startsWith("rin_d1_bm=mock-bookmark;"))).toBe(true);

    const getRes = await app.fetch(new Request("https://rin.example/v1/site"), env);
    expect(getRes.status).toBe(200);
    expect(sessionCalls[1]).toBe("first-unconstrained");
    expect(getRes.headers.get("X-D1-Bookmark")).toBe("mock-bookmark");
    expect(getRes.headers.getSetCookie().some((c) => c.startsWith("rin_d1_bm="))).toBe(false);

    const loginRes = await app.fetch(
      new Request("https://rin.example/v1/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: "rin_d1_bm=bm-from-cookie-1",
        },
        body: JSON.stringify({ username: "admin", password: "password123", mode: "cookie" }),
      }),
      env,
    );
    expect(loginRes.status).toBe(200);
    expect(sessionCalls[2]).toBe("bm-from-cookie-1");
    expect(
      loginRes.headers.getSetCookie().some((c) => c.startsWith("rin_d1_bm=mock-bookmark;")),
    ).toBe(true);

    const headerRes = await app.fetch(
      new Request("https://rin.example/v1/site", {
        headers: { "X-D1-Bookmark": "bm-from-header-2" },
      }),
      env,
    );
    expect(headerRes.status).toBe(200);
    expect(sessionCalls[3]).toBe("bm-from-header-2");
  });

  test("wrapD1WithTiming formats D1 replica/primary region and SQL duration in Server-Timing", async () => {
    const { ServerTiming, wrapD1WithTiming } = await import("@openrin/server/timing");
    const timing = new ServerTiming();
    const fakeD1 = {
      prepare() {
        return {
          bind() {
            return this;
          },
          async all() {
            return {
              results: [],
              success: true,
              meta: { served_by_primary: false, served_by_region: "APAC", duration: 0.42 },
            };
          },
          async run() {
            return {
              results: [],
              success: true,
              meta: { served_by_primary: true, served_by_region: "WNAM", duration: 0.81 },
            };
          },
        };
      },
      async batch() {
        return [];
      },
      async exec() {
        return { count: 0, duration: 0 };
      },
      withSession() {
        return this;
      },
      async dump() {
        return new ArrayBuffer(0);
      },
    } as unknown as D1Database;

    const wrapped = wrapD1WithTiming(fakeD1, timing);
    await wrapped.prepare("SELECT * FROM users").all();
    await wrapped.prepare("INSERT INTO sessions VALUES (?)").run();

    const header = timing.formatHeader(false);
    expect(header).toContain('desc="SELECT users [replica/APAC sql=0.4ms]"');
    expect(header).toContain('desc="INSERT sessions [primary/WNAM sql=0.8ms]"');
  });

  test("admin comments list, moderate, and delete each use <= 2 D1 RTTs once feature cache is warm", async () => {
    const { app, env, sqlite, token, resetRtt, getRtt } = await setupServerTestEnv();
    const now = new Date().toISOString();

    sqlite
      .prepare("UPDATE site_settings SET value_json = ? WHERE key = 'modules.states'")
      .run(JSON.stringify({ analytics: true, comments: true }));

    sqlite
      .prepare(
        "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, toc_json, features_json, render_version, render_mode, sort_order, updated_at) VALUES (1, 'zh-CN', '测试文章标题', '', 'body', '<p>body</p>', '[]', '{}', 1, 'browser-full', 0, ?)",
      )
      .run(now);

    sqlite
      .prepare(
        "INSERT INTO comments (id, entry_id, user_id, parent_id, guest_name, guest_email, guest_website, content, status, created_at, updated_at) VALUES (10, 1, NULL, NULL, 'Alice', 'alice@example.com', '', 'Parent comment', 'pending', ?, ?)",
      )
      .run(now, now);

    sqlite
      .prepare(
        "INSERT INTO comments (id, entry_id, user_id, parent_id, guest_name, guest_email, guest_website, content, status, created_at, updated_at) VALUES (11, 1, NULL, 10, 'Bob', 'bob@example.com', '', 'Child reply', 'pending', ?, ?)",
      )
      .run(now, now);

    // Warm requireFeature("comments") cache
    const warmRes = await app.fetch(
      new Request("https://rin.example/v1/admin/comments", {
        headers: { Authorization: `Bearer ${token}` },
      }),
      env,
    );
    expect(warmRes.status).toBe(200);

    resetRtt();
    const listRes = await app.fetch(
      new Request("https://rin.example/v1/admin/comments", {
        headers: { Authorization: `Bearer ${token}` },
      }),
      env,
    );
    expect(listRes.status).toBe(200);
    expect(getRtt()).toBeLessThanOrEqual(2);
    const listBody = (await listRes.json()) as {
      items: Array<{ id: number; entryTitle: string; parentId: number | null; status: string }>;
    };
    expect(listBody.items.length).toBe(2);
    expect(listBody.items[0]?.entryTitle).toBe("测试文章标题");

    resetRtt();
    const patchRes = await app.fetch(
      new Request("https://rin.example/v1/admin/comments/10", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ status: "approved" }),
      }),
      env,
    );
    expect(patchRes.status).toBe(200);
    expect(getRtt()).toBeLessThanOrEqual(2);
    const patchBody = (await patchRes.json()) as {
      ok: boolean;
      status: string;
      cacheEpoch: number;
    };
    expect(patchBody.ok).toBe(true);
    expect(patchBody.status).toBe("approved");
    expect(patchBody.cacheEpoch).toBeGreaterThanOrEqual(2);

    resetRtt();
    const delRes = await app.fetch(
      new Request("https://rin.example/v1/admin/comments/10", {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      }),
      env,
    );
    expect(delRes.status).toBe(200);
    expect(getRtt()).toBeLessThanOrEqual(2);
    const delBody = (await delRes.json()) as { ok: boolean; cacheEpoch: number };
    expect(delBody.ok).toBe(true);
    expect(delBody.cacheEpoch).toBeGreaterThan(patchBody.cacheEpoch);

    const childRow = sqlite.prepare("SELECT parent_id FROM comments WHERE id = 11").get() as {
      parent_id: number | null;
    };
    expect(childRow.parent_id).toBeNull();

    const notFoundRes = await app.fetch(
      new Request("https://rin.example/v1/admin/comments/999", {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      }),
      env,
    );
    expect(notFoundRes.status).toBe(404);
  });

  test("GET /v1/admin/settings and GET /v1/site emit ETag and return 304 Not Modified on If-None-Match", async () => {
    const { app, env, token } = await setupServerTestEnv();

    const adminRes1 = await app.fetch(
      new Request("https://rin.example/v1/admin/settings", {
        headers: { Authorization: `Bearer ${token}` },
      }),
      env,
    );
    expect(adminRes1.status).toBe(200);
    const adminEtag1 = adminRes1.headers.get("ETag");
    expect(adminEtag1).toBeTruthy();

    const adminRes304 = await app.fetch(
      new Request("https://rin.example/v1/admin/settings", {
        headers: {
          Authorization: `Bearer ${token}`,
          "If-None-Match": adminEtag1!,
        },
      }),
      env,
    );
    expect(adminRes304.status).toBe(304);

    const siteRes1 = await app.fetch(new Request("https://rin.example/v1/site"), env);
    expect(siteRes1.status).toBe(200);
    const siteEtag1 = siteRes1.headers.get("ETag");
    expect(siteEtag1).toBeTruthy();

    const siteRes304 = await app.fetch(
      new Request("https://rin.example/v1/site", {
        headers: { "If-None-Match": siteEtag1! },
      }),
      env,
    );
    expect(siteRes304.status).toBe(304);

    await app.fetch(
      new Request("https://rin.example/v1/admin/settings", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ siteName: "Rin ETag Updated" }),
      }),
      env,
    );

    const adminRes2 = await app.fetch(
      new Request("https://rin.example/v1/admin/settings", {
        headers: {
          Authorization: `Bearer ${token}`,
          "If-None-Match": adminEtag1!,
        },
      }),
      env,
    );
    expect(adminRes2.status).toBe(200);
    expect(adminRes2.headers.get("ETag")).not.toBe(adminEtag1);

    const siteRes2 = await app.fetch(
      new Request("https://rin.example/v1/site", {
        headers: { "If-None-Match": siteEtag1! },
      }),
      env,
    );
    expect(siteRes2.status).toBe(200);
    expect(siteRes2.headers.get("ETag")).not.toBe(siteEtag1);
  });
});
