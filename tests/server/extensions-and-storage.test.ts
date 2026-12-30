import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fetchSiteContextFast } from "@openrin/blog-core";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import type { RinEnv, ServerEnv } from "@openrin/server";
import { type CreateApiAppOptions, createApiApp, Router } from "@openrin/server";
import { hashPassword, needsPasswordRehash, verifyPassword } from "@openrin/server/crypto";
import { buildS3Target, resolveR2Bucket } from "@openrin/server/storage";
import { createSqliteD1Mock } from "./d1-mock.ts";
import { createMockTaskQueue, drainMockTaskQueue, TEST_BUILTIN_PLUGINS } from "./test-plugins.ts";

async function createTestApp(extra?: {
  communityPlugins?: CreateApiAppOptions["communityPlugins"];
}) {
  const sqlite = new Database(":memory:");
  sqlite.exec(readFileSync(resolve(import.meta.dir, "../../migrations/0000_init.sql"), "utf8"));
  sqlite.exec(
    readFileSync(resolve(import.meta.dir, "../../migrations/0001_moment_translations.sql"), "utf8"),
  );
  sqlite.exec(
    readFileSync(
      resolve(import.meta.dir, "../../migrations/0002_entry_translation_order.sql"),
      "utf8",
    ),
  );
  sqlite.exec(
    readFileSync(resolve(import.meta.dir, "../../migrations/0008_perf_indexes.sql"), "utf8"),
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
  const mockQueue = createMockTaskQueue();
  const env: RinEnv = { DB: d1, JWT_SECRET: "test-secret", TASK_QUEUE: mockQueue.binding };
  const rawApp = createApiApp({
    plugins: TEST_BUILTIN_PLUGINS,
    communityPlugins: extra?.communityPlugins,
  });
  const app = {
    ...rawApp,
    async fetch(request: Request, reqEnv: RinEnv = env, ctx?: ExecutionContext) {
      const res = await rawApp.fetch(request, reqEnv, ctx);
      if (mockQueue.messages.length > 0) {
        await drainMockTaskQueue(mockQueue, reqEnv);
      }
      return res;
    },
  };
  return { sqlite, d1, env, app, queue: mockQueue };
}

async function loginAsAdmin(
  app: { fetch(request: Request, env: RinEnv): Promise<Response> },
  env: RinEnv,
) {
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

  test("community plugin routes mount and dispose cleanly on module toggle", async () => {
    const { app, env } = await createTestApp({
      communityPlugins: [
        {
          id: "guestbook",
          defaultEnabled: true,
          manifest: {
            id: "guestbook",
            name: "Guestbook",
            description: "Community guestbook",
            defaultEnabled: true,
            slots: ["header:actions"],
            navPath: "/guestbook",
            community: true,
          },
          load: () =>
            defineServerPlugin({
              id: "guestbook",
              inject: ["router"],
              apply(ctx) {
                const sub = new Router<ServerEnv>();
                sub.get("/ping", (c) => c.json({ pong: true }));
                ctx.onDispose(ctx.require("router").route("/v1/plugins/guestbook", sub as never));
              },
            }),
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
    expect(pingBlocked.status).toBe(404);
  });

  test("friends notice Markdown compiles & sanitizes XSS, preserves autoAccept, and site exposes explicit navigation", async () => {
    const { app, env } = await createTestApp();
    const cookie = await loginAsAdmin(app, env);

    const autoAcceptRes = await app.fetch(
      new Request("http://localhost/v1/admin/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ sections: { friends: { autoAccept: true } } }),
      }),
      env,
    );
    expect(autoAcceptRes.status).toBe(200);

    const noticeRes = await app.fetch(
      new Request("http://localhost/v1/admin/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({
          sections: {
            friends: { noticeMd: "## 申请须知\n\n请先添加本站友链<script>alert(1)</script>" },
          },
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
      sections: { friends: { autoAccept: boolean; noticeMd: string } };
    };
    expect(adminSettings.sections.friends.autoAccept).toBe(true);
    expect(adminSettings.sections.friends.noticeMd).toContain("## 申请须知");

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

    // Configure explicit navigation items via PATCH /v1/admin/settings
    const navSaveRes = await app.fetch(
      new Request("http://localhost/v1/admin/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({
          navigation: [
            {
              id: "custom-about",
              kind: "custom",
              href: "/about",
              label: "关于",
              labels: { "zh-CN": "关于", en: "About" },
              visible: true,
            },
            {
              id: "custom-github",
              kind: "custom",
              href: "https://github.com/openRin/Rin",
              label: "GitHub",
              visible: true,
              external: true,
            },
          ],
        }),
      }),
      env,
    );
    expect(navSaveRes.status).toBe(200);

    // Batch-updating legacy type="page" entries emits entry scope (not full)
    const aboutCreated = (await createAboutRes.json()) as { id: number };
    const batchPageRes = await app.fetch(
      new Request("http://localhost/v1/admin/entries/batch", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ ids: [aboutCreated.id], action: "pin" }),
      }),
      env,
    );
    expect(batchPageRes.status).toBe(200);

    const siteRes = await app.fetch(new Request("http://localhost/v1/site"), env);
    expect(siteRes.status).toBe(200);
    const { fetchFriendsPageFast } = await import(
      "../../plugins/friends/src/server/fast-reader.ts"
    );
    const friendsPage = await fetchFriendsPageFast(env.DB);
    expect(friendsPage.noticeHtml).toContain("<h2");
    expect(friendsPage.noticeHtml).toContain("申请须知");
    expect(friendsPage.noticeHtml).not.toContain("<script>");
    const fastSite = await fetchSiteContextFast(env.DB);
    expect(
      fastSite.navigation?.some((item) => item.href === "/about" && item.labels?.en === "About"),
    ).toBe(true);
    expect(
      fastSite.navigation?.some(
        (item) => item.href === "https://github.com/openRin/Rin" && item.external === true,
      ),
    ).toBe(true);
  });

  test("AI summary locks to target locale, AI translate supports blocks + aiSummary synergy, and entry save preserves/updates aiSummary", async () => {
    const { app, env, d1 } = await createTestApp();
    const db = d1;
    const cookie = await loginAsAdmin(app, env);

    // Configure AI
    await app.fetch(
      new Request("http://localhost/v1/admin/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({
          sections: {
            ai: {
              apiUrl: "https://ai.example/v1",
              model: "gpt-4o-mini",
              prompt: "Summarize concisely.",
              apiKey: "sk-test",
            },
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
      const { generateAiSummaryForEntry } = await import(
        "../../plugins/ai-summary/src/server/generate.ts"
      );
      const { translateWithAi } = await import("../../plugins/entries/src/ai/translate-text.ts");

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

  test("siteFavicon and siteFooter support Markdown and up to 128 KB raw HTML/CSS/JS while rejecting oversized payloads", async () => {
    const { app, env } = await createTestApp();
    const cookie = await loginAsAdmin(app, env);

    // 1. Plain Markdown still renders as anchor HTML
    const mdRes = await app.fetch(
      new Request("http://localhost/v1/admin/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({
          siteFavicon: "/blob/site-favicon.webp",
          siteFooter: "[ICP](https://beian.miit.gov.cn/)",
        }),
      }),
      env,
    );
    expect(mdRes.status).toBe(200);

    const mdPublicRes = await app.fetch(new Request("http://localhost/v1/site"), env);
    const mdPublicJson = (await mdPublicRes.json()) as {
      site: { siteFavicon?: string; footerHtml?: string };
    };
    expect(mdPublicJson.site.siteFavicon).toBe("/blob/site-favicon.webp");
    expect(mdPublicJson.site.footerHtml).toContain('href="https://beian.miit.gov.cn/"');
    expect(mdPublicJson.site.footerHtml).toContain("ICP");

    // 2. Raw HTML with <style> and <script> (>10,000 chars, up to 128 KB) persists verbatim
    const paddingComment = `<!-- ${"x".repeat(12_000)} -->`;
    const rawFooter = `<style>.custom-footer{color:inherit}</style><div class="custom-footer">Custom Footer</div>${paddingComment}<script>window.__rinFooterLoaded=true;</script>`;
    expect(rawFooter.length).toBeGreaterThan(10_000);
    expect(rawFooter.length).toBeLessThanOrEqual(131_072);

    const rawPatchRes = await app.fetch(
      new Request("http://localhost/v1/admin/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ siteFooter: rawFooter }),
      }),
      env,
    );
    expect(rawPatchRes.status).toBe(200);

    const adminRes = await app.fetch(
      new Request("http://localhost/v1/admin/settings", { headers: { Cookie: cookie } }),
      env,
    );
    const adminJson = (await adminRes.json()) as { siteFavicon: string; siteFooter: string };
    expect(adminJson.siteFavicon).toBe("/blob/site-favicon.webp");
    expect(adminJson.siteFooter).toBe(rawFooter);

    const publicRes = await app.fetch(new Request("http://localhost/v1/site"), env);
    const publicJson = (await publicRes.json()) as {
      site: { siteFavicon?: string; footerHtml?: string };
    };
    expect(publicJson.site.footerHtml).toContain("<style>.custom-footer{color:inherit}</style>");
    expect(publicJson.site.footerHtml).toContain("<script>window.__rinFooterLoaded=true;</script>");
    expect(publicJson.site.footerHtml).toBe(rawFooter);

    // 3. Exceeding 131,072 chars returns 400 VALIDATION_ERROR
    const tooLargeRes = await app.fetch(
      new Request("http://localhost/v1/admin/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ siteFooter: "a".repeat(131_073) }),
      }),
      env,
    );
    expect(tooLargeRes.status).toBe(400);
    const tooLargeJson = (await tooLargeRes.json()) as { error?: { code?: string } };
    expect(tooLargeJson.error?.code).toBe("VALIDATION_ERROR");
  });

  test("Rin archive export/import deduplicates all resources, supports selective scopes, and preserves nested comments", async () => {
    const { app, env } = await createTestApp();
    const cookie = await loginAsAdmin(app, env);

    // 1. Seed post, listed page, moment, friend, and 3-level nested comments
    const postRes = await app.fetch(
      new Request("http://localhost/v1/admin/entries", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({
          slug: "archive-post",
          type: "post",
          status: "published",
          listed: true,
          translations: [
            { locale: "zh-CN", title: "备份文章", contentMd: "正文", renderedHtml: "<p>正文</p>" },
          ],
        }),
      }),
      env,
    );
    const post = (await postRes.json()) as { id: number };

    await app.fetch(
      new Request("http://localhost/v1/admin/entries", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({
          slug: "about",
          type: "page",
          status: "published",
          listed: true,
          translations: [
            { locale: "zh-CN", title: "关于", contentMd: "关于页", renderedHtml: "<p>关于页</p>" },
          ],
        }),
      }),
      env,
    );

    await app.fetch(
      new Request("http://localhost/v1/moments", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ contentMd: "一条动态", renderedHtml: "<p>一条动态</p>", media: [] }),
      }),
      env,
    );

    await app.fetch(
      new Request("http://localhost/v1/admin/friends", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({
          name: "Rin Friend",
          siteUrl: "https://friend.example/",
          avatarUrl: "http://127.0.0.1:1/avatar.png",
          description: "Friend",
          status: "approved",
          sortOrder: 0,
        }),
      }),
      env,
    );

    const rootCommentRes = await app.fetch(
      new Request("http://localhost/v1/comments", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ entryId: post.id, content: "根评论" }),
      }),
      env,
    );
    const rootComment = (await rootCommentRes.json()) as { comment: { id: number } };

    const reply1Res = await app.fetch(
      new Request("http://localhost/v1/comments", {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.101" },
        body: JSON.stringify({
          entryId: post.id,
          parentId: rootComment.comment.id,
          guestName: "Alice",
          content: "一级回复",
        }),
      }),
      env,
    );
    const reply1 = (await reply1Res.json()) as { comment: { id: number } };

    await app.fetch(
      new Request("http://localhost/v1/comments", {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.102" },
        body: JSON.stringify({
          entryId: post.id,
          parentId: reply1.comment.id,
          guestName: "Bob",
          content: "二级回复",
        }),
      }),
      env,
    );

    // 2. Export .zip
    const exportRes = await app.fetch(
      new Request("http://localhost/v1/admin/import/export", { headers: { Cookie: cookie } }),
      env,
    );
    expect(exportRes.status).toBe(200);
    const zipBytes = new Uint8Array(await exportRes.arrayBuffer());

    // 3. Re-import into the SAME DB -> 0 duplicates
    const sameForm = new FormData();
    sameForm.append("file", new File([zipBytes], "backup.zip", { type: "application/zip" }));
    const reimportRes = await app.fetch(
      new Request("http://localhost/v1/admin/import/rin-archive", {
        method: "POST",
        headers: { Cookie: cookie },
        body: sameForm,
      }),
      env,
    );
    expect(reimportRes.status).toBe(200);
    const reimportStats = (await reimportRes.json()) as {
      importedEntries: number;
      importedMoments: number;
      importedFriends: number;
      importedComments: number;
      skipped: number;
    };
    expect(reimportStats.importedEntries).toBe(0);
    expect(reimportStats.importedMoments).toBe(0);
    expect(reimportStats.importedFriends).toBe(0);
    expect(reimportStats.importedComments).toBe(0);
    expect(reimportStats.skipped).toBeGreaterThanOrEqual(7);

    // 4. Fresh DB selective import: Friends ONLY
    const fresh1 = await createTestApp();
    const freshCookie1 = await loginAsAdmin(fresh1.app, fresh1.env);
    const friendsOnlyForm = new FormData();
    friendsOnlyForm.append("file", new File([zipBytes], "backup.zip", { type: "application/zip" }));
    friendsOnlyForm.append("includeEntries", "false");
    friendsOnlyForm.append("includeMoments", "false");
    friendsOnlyForm.append("includeFriends", "true");
    friendsOnlyForm.append("includeComments", "false");
    const friendsOnlyRes = await fresh1.app.fetch(
      new Request("http://localhost/v1/admin/import/rin-archive", {
        method: "POST",
        headers: { Cookie: freshCookie1 },
        body: friendsOnlyForm,
      }),
      fresh1.env,
    );
    const friendsOnlyStats = (await friendsOnlyRes.json()) as {
      importedEntries: number;
      importedMoments: number;
      importedFriends: number;
      importedComments: number;
    };
    expect(friendsOnlyStats).toMatchObject({
      importedEntries: 0,
      importedMoments: 0,
      importedFriends: 1,
      importedComments: 0,
    });

    // 5. Fresh DB full import -> nested comments & page type preserved, second import skips all
    const fresh2 = await createTestApp();
    const freshCookie2 = await loginAsAdmin(fresh2.app, fresh2.env);
    const fullForm = new FormData();
    fullForm.append("file", new File([zipBytes], "backup.zip", { type: "application/zip" }));
    const fullRes = await fresh2.app.fetch(
      new Request("http://localhost/v1/admin/import/rin-archive", {
        method: "POST",
        headers: { Cookie: freshCookie2 },
        body: fullForm,
      }),
      fresh2.env,
    );
    const fullStats = (await fullRes.json()) as {
      importedEntries: number;
      importedMoments: number;
      importedFriends: number;
      importedComments: number;
    };
    expect(fullStats).toMatchObject({
      importedEntries: 2,
      importedMoments: 1,
      importedFriends: 1,
      importedComments: 3,
    });

    const commentsListRes = await fresh2.app.fetch(
      new Request("http://localhost/v1/admin/comments", { headers: { Cookie: freshCookie2 } }),
      fresh2.env,
    );
    const commentsList = (await commentsListRes.json()) as {
      items: Array<{ id: number; parentId: number | null; content: string }>;
    };
    const impRoot = commentsList.items.find((c) => c.content === "根评论");
    const impReply1 = commentsList.items.find((c) => c.content === "一级回复");
    const impReply2 = commentsList.items.find((c) => c.content === "二级回复");
    expect(impRoot?.parentId).toBeNull();
    expect(impReply1?.parentId).toBe(impRoot?.id);
    expect(impReply2?.parentId).toBe(impReply1?.id);

    const aboutRes = await fresh2.app.fetch(
      new Request("http://localhost/v1/entries/about"),
      fresh2.env,
    );
    const aboutEntry = (await aboutRes.json()) as { type: string };
    expect(aboutEntry.type).toBe("page");
  });

  test("rejects malformed archive JSON cleanly and improves WXR entity/tag/status/slug handling", async () => {
    const { app, env } = await createTestApp();
    const cookie = await loginAsAdmin(app, env);

    // 1. Malformed archive JSON shape (feeds: {}) returns 400 instead of 500
    const { buildNativeZip } = await import("../../plugins/importer/src/lib/zip-native.ts");
    const badZip = await buildNativeZip([
      {
        name: "manifest.json",
        bytes: Buffer.from(
          JSON.stringify({
            version: "rin-export-v1",
            source: "next",
            exportedAt: "2026-12-16T00:00:00Z",
          }),
          "utf8",
        ),
        compress: true,
      },
      {
        name: "feeds.json",
        bytes: Buffer.from('{"not":"an-array"}', "utf8"),
        compress: true,
      },
    ]);
    const badForm = new FormData();
    badForm.append("file", new File([Buffer.from(badZip)], "bad.zip", { type: "application/zip" }));
    const badRes = await app.fetch(
      new Request("http://localhost/v1/admin/import/rin-archive", {
        method: "POST",
        headers: { Cookie: cookie },
        body: badForm,
      }),
      env,
    );
    expect(badRes.status).toBe(400);

    // 2. WXR entities, single-quoted tags/categories, trash skipping, and unique fallback slugs
    const wxrXml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:wp="http://wordpress.org/export/1.2/" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:excerpt="http://wordpress.org/export/1.2/excerpt/">
  <channel>
    <item>
      <title>A &amp; B</title>
      <wp:post_type>post</wp:post_type>
      <wp:post_name></wp:post_name>
      <wp:status>publish</wp:status>
      <category domain='post_tag'><![CDATA[TagOne]]></category>
      <category domain='category'><![CDATA[CatTwo]]></category>
      <content:encoded><![CDATA[<p>Body 1</p>]]></content:encoded>
      <wp:comment>
        <wp:comment_id>11</wp:comment_id>
        <wp:comment_author>Alice</wp:comment_author>
        <wp:comment_author_email>alice@example.com</wp:comment_author_email>
        <wp:comment_author_url>https://alice.example</wp:comment_author_url>
        <wp:comment_date_gmt>2026-01-01 00:00:00</wp:comment_date_gmt>
        <wp:comment_content><![CDATA[<p>Hello from WP</p>]]></wp:comment_content>
        <wp:comment_approved>1</wp:comment_approved>
        <wp:comment_type>comment</wp:comment_type>
        <wp:comment_parent>0</wp:comment_parent>
      </wp:comment>
      <wp:comment>
        <wp:comment_id>12</wp:comment_id>
        <wp:comment_author>Bob</wp:comment_author>
        <wp:comment_date_gmt>2026-01-01 01:00:00</wp:comment_date_gmt>
        <wp:comment_content><![CDATA[Pending reply]]></wp:comment_content>
        <wp:comment_approved>0</wp:comment_approved>
        <wp:comment_type>comment</wp:comment_type>
        <wp:comment_parent>11</wp:comment_parent>
      </wp:comment>
    </item>
    <item>
      <title>纯中文标题二</title>
      <wp:post_type>post</wp:post_type>
      <wp:post_name></wp:post_name>
      <wp:status>publish</wp:status>
      <content:encoded><![CDATA[<p>Body 2</p>]]></content:encoded>
    </item>
    <item>
      <title>纯中文标题三</title>
      <wp:post_type>post</wp:post_type>
      <wp:post_name></wp:post_name>
      <wp:status>publish</wp:status>
      <content:encoded><![CDATA[<p>Body 3</p>]]></content:encoded>
    </item>
    <item>
      <title>Trashed Post</title>
      <wp:post_type>post</wp:post_type>
      <wp:status>trash</wp:status>
      <content:encoded><![CDATA[<p>Trash</p>]]></content:encoded>
    </item>
  </channel>
</rss>`;
    const wxrRes = await app.fetch(
      new Request("http://localhost/v1/admin/import/wordpress", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ xml: wxrXml }),
      }),
      env,
    );
    expect(wxrRes.status).toBe(200);
    const wxrStats = (await wxrRes.json()) as {
      importedEntries: number;
      importedComments: number;
      skipped: number;
    };
    expect(wxrStats.importedEntries).toBe(3);
    expect(wxrStats.importedComments).toBe(2);
    expect(wxrStats.skipped).toBe(1);

    const listRes = await app.fetch(
      new Request("http://localhost/v1/admin/entries", { headers: { Cookie: cookie } }),
      env,
    );
    const listJson = (await listRes.json()) as {
      items: Array<{ id: number; translations: Array<{ title: string }> }>;
    };
    const ab = listJson.items.find((it) => it.translations.some((t) => t.title === "A & B"));
    expect(ab).toBeDefined();
    const detailRes = await app.fetch(
      new Request(`http://localhost/v1/admin/entries/${ab!.id}`, { headers: { Cookie: cookie } }),
      env,
    );
    const detailJson = (await detailRes.json()) as { tagSlugs: string[] };
    expect(detailJson.tagSlugs.sort()).toEqual(["cattwo", "tagone"]);

    const commentsRes = await app.fetch(
      new Request(`http://localhost/v1/comments?entryId=${ab!.id}`),
      env,
    );
    expect(commentsRes.status).toBe(200);
    const commentsJson = (await commentsRes.json()) as {
      items: Array<{ authorName: string; content: string; authorWebsite: string | null }>;
    };
    expect(commentsJson.items).toHaveLength(1);
    expect(commentsJson.items[0]).toMatchObject({
      authorName: "Alice",
      content: "Hello from WP",
      authorWebsite: "https://alice.example/",
    });
  });

  test("scrypt password hashing, legacy PBKDF2 auto-rehash on login, and >100k iteration cap", async () => {
    const scryptHash = await hashPassword("secret-pass-123");
    expect(scryptHash.startsWith("scrypt$")).toBe(true);
    expect(await verifyPassword("secret-pass-123", scryptHash)).toBe(true);
    expect(await verifyPassword("wrong-pass", scryptHash)).toBe(false);
    expect(needsPasswordRehash(scryptHash)).toBe(false);

    // Reject PBKDF2 hashes above 100k iterations (Cloudflare Free Tier CPU limit)
    expect(await verifyPassword("secret-pass-123", "pbkdf2$150000$abcd$efgh")).toBe(false);

    // Create legacy 100k PBKDF2 hash and verify login auto-upgrades it to scrypt$
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const keyMaterial = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode("admin123456"),
      "PBKDF2",
      false,
      ["deriveBits"],
    );
    const derived = new Uint8Array(
      await crypto.subtle.deriveBits(
        { name: "PBKDF2", salt, iterations: 100_000, hash: "SHA-256" },
        keyMaterial,
        256,
      ),
    );
    const legacyHash = `pbkdf2$100000$${Buffer.from(salt).toString("base64url")}$${Buffer.from(derived).toString("base64url")}`;
    expect(needsPasswordRehash(legacyHash)).toBe(true);
    expect(await verifyPassword("admin123456", legacyHash)).toBe(true);

    const { sqlite, app, env } = await createTestApp();
    sqlite.prepare("UPDATE users SET password_hash = ? WHERE id = 1").run(legacyHash);
    const loginRes = await app.fetch(
      new Request("http://localhost/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "admin", password: "admin123456", mode: "token" }),
      }),
      env,
    );
    expect(loginRes.status).toBe(200);

    const updatedUser = sqlite.prepare("SELECT password_hash FROM users WHERE id = 1").get() as {
      password_hash: string;
    };
    expect(updatedUser.password_hash.startsWith("scrypt$")).toBe(true);
  });
});
