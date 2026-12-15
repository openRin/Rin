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

  test("friends notice Markdown compiles & sanitizes XSS, preserves autoAccept, and site exposes navPages", async () => {
    const { app, env } = await createTestApp();
    const cookie = await loginAsAdmin(app, env);

    const autoAcceptRes = await app.fetch(
      new Request("http://localhost/v1/admin/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ friends: { autoAccept: true } }),
      }),
      env,
    );
    expect(autoAcceptRes.status).toBe(200);

    const noticeRes = await app.fetch(
      new Request("http://localhost/v1/admin/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({
          friends: { noticeMd: "## 申请须知\n\n请先添加本站友链<script>alert(1)</script>" },
        }),
      }),
      env,
    );
    expect(noticeRes.status).toBe(200);

    const adminSettingsRes = await app.fetch(
      new Request("http://localhost/v1/admin/settings", { headers: { Cookie: cookie } }),
      env,
    );
    const adminSettings = (await adminSettingsRes.json()) as {
      friends: { autoAccept: boolean; noticeMd: string };
    };
    expect(adminSettings.friends.autoAccept).toBe(true);
    expect(adminSettings.friends.noticeMd).toContain("## 申请须知");

    // Create a published listed page ("about") and an unlisted/draft page
    const createAboutRes = await app.fetch(
      new Request("http://localhost/v1/admin/entries", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({
          slug: "about",
          type: "page",
          status: "published",
          listed: true,
          translations: [
            {
              locale: "zh-CN",
              title: "关于",
              contentMd: "关于本站",
              renderedHtml: "<p>关于本站</p>",
            },
            { locale: "en", title: "About", contentMd: "About", renderedHtml: "<p>About</p>" },
          ],
        }),
      }),
      env,
    );
    expect(createAboutRes.status).toBe(201);

    const createHiddenRes = await app.fetch(
      new Request("http://localhost/v1/admin/entries", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({
          slug: "hidden-page",
          type: "page",
          status: "published",
          listed: false,
          translations: [
            { locale: "zh-CN", title: "隐藏", contentMd: "隐藏", renderedHtml: "<p>隐藏</p>" },
          ],
        }),
      }),
      env,
    );
    expect(createHiddenRes.status).toBe(201);

    const siteRes = await app.fetch(new Request("http://localhost/v1/site"), env);
    expect(siteRes.status).toBe(200);
    const siteJson = (await siteRes.json()) as {
      site: {
        friendsNoticeHtml?: string;
        navPages?: Array<{ slug: string; titles: Record<string, string> }>;
      };
    };
    expect(siteJson.site.friendsNoticeHtml).toContain("<h2");
    expect(siteJson.site.friendsNoticeHtml).toContain("申请须知");
    expect(siteJson.site.friendsNoticeHtml).not.toContain("<script>");
    expect(siteJson.site.navPages?.some((p) => p.slug === "about" && p.titles.en === "About")).toBe(
      true,
    );
    expect(siteJson.site.navPages?.some((p) => p.slug === "hidden-page")).toBe(false);
  });

  test("AI summary locks to target locale, AI translate supports blocks + aiSummary synergy, and entry save preserves/updates aiSummary", async () => {
    const { app, env, d1 } = await createTestApp();
    const { createDb } = await import("@rin/db");
    const db = createDb(d1);
    const cookie = await loginAsAdmin(app, env);

    // Configure AI
    await app.fetch(
      new Request("http://localhost/v1/admin/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({
          ai: {
            apiUrl: "https://ai.example/v1",
            model: "gpt-4o-mini",
            prompt: "Summarize concisely.",
            apiKey: "sk-test",
          },
        }),
      }),
      env,
    );

    const createRes = await app.fetch(
      new Request("http://localhost/v1/admin/entries", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({
          slug: "ai-sync-test",
          type: "post",
          status: "published",
          translations: [
            {
              locale: "zh-CN",
              title: "测试标题",
              contentMd: "第一段\n\n第二段",
              renderedHtml: "<p>第一段</p><p>第二段</p>",
            },
          ],
        }),
      }),
      env,
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { id: number };

    const origFetch = globalThis.fetch;
    const capturedBodies: Array<Record<string, unknown>> = [];
    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body ?? "{}")) as {
        messages?: Array<{ role: string; content: string }>;
      };
      capturedBodies.push(parsed);
      const sys = parsed.messages?.[0]?.content ?? "";
      if (sys.includes('"blocks"')) {
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: JSON.stringify({ blocks: ["Second paragraph"] }) } }],
          }),
          { status: 200 },
        );
      }
      if (sys.includes("Translate the provided blog entry")) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    title: "Test Title",
                    summary: "Test summary",
                    aiSummary: "Synced AI summary",
                    contentMd: "First paragraph\n\nSecond paragraph",
                  }),
                },
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ choices: [{ message: { content: "这是中文摘要" } }] }), {
        status: 200,
      });
    }) as typeof fetch;

    try {
      const { generateAiSummaryForEntry } = await import("../ai-summary.ts");
      const { translateWithAi } = await import("../ai-translate.ts");

      // 1. AI summary enforces zh-CN locale + accepts live override
      const sumRes = await generateAiSummaryForEntry(db, created.id, "zh-CN", {
        title: "实时标题",
        contentMd: "实时正文",
      });
      expect(sumRes.ok).toBe(true);
      expect(sumRes.aiSummary).toBe("这是中文摘要");
      const sumMsgs = capturedBodies[0]?.messages as Array<{ content: string }> | undefined;
      expect(sumMsgs?.[0]?.content).toContain("简体中文 (zh-CN)");
      expect(sumMsgs?.[1]?.content).toContain("实时正文");

      // 2. AI translate syncs aiSummary + instructions
      const trRes = await translateWithAi(db, {
        kind: "entry",
        sourceLocale: "zh-CN",
        targetLocale: "en",
        title: "实时标题",
        summary: "",
        aiSummary: "这是中文摘要",
        contentMd: "第一段\n\n第二段",
        instructions: "Keep Rin literal",
      });
      expect(trRes.ok).toBe(true);
      expect(trRes.aiSummary).toBe("Synced AI summary");
      const trMsgs = capturedBodies[1]?.messages as Array<{ content: string }> | undefined;
      expect(trMsgs?.[0]?.content).toContain("Keep Rin literal");

      // 3. AI translate supports selective blocks mode
      const blkRes = await translateWithAi(db, {
        kind: "entry",
        sourceLocale: "zh-CN",
        targetLocale: "en",
        blocks: ["第二段"],
      });
      expect(blkRes.ok).toBe(true);
      expect(blkRes.blocks).toEqual(["Second paragraph"]);
    } finally {
      globalThis.fetch = origFetch;
    }

    // 4. PUT entry persists explicit aiSummary per locale
    const updateRes = await app.fetch(
      new Request(`http://localhost/v1/admin/entries/${created.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({
          slug: "ai-sync-test",
          type: "post",
          status: "published",
          translations: [
            {
              locale: "zh-CN",
              title: "测试标题",
              aiSummary: "手动微调中文摘要",
              contentMd: "第一段\n\n第二段",
              renderedHtml: "<p>第一段</p><p>第二段</p>",
            },
            {
              locale: "en",
              title: "Test Title",
              aiSummary: "Synced AI summary",
              contentMd: "First paragraph\n\nSecond paragraph",
              renderedHtml: "<p>First paragraph</p><p>Second paragraph</p>",
            },
          ],
        }),
      }),
      env,
    );
    expect(updateRes.status).toBe(200);

    const detailRes = await app.fetch(
      new Request(`http://localhost/v1/admin/entries/${created.id}`, {
        headers: { Cookie: cookie },
      }),
      env,
    );
    const detail = (await detailRes.json()) as {
      translations: Array<{ locale: string; aiSummary: string | null }>;
    };
    expect(detail.translations.find((t) => t.locale === "zh-CN")?.aiSummary).toBe(
      "手动微调中文摘要",
    );
    expect(detail.translations.find((t) => t.locale === "en")?.aiSummary).toBe("Synced AI summary");
  });
});
