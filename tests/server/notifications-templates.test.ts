import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import { createApiApp, type RegisteredServerPluginEntry, type RinEnv } from "@openrin/server";
import { hashPassword } from "@openrin/server/crypto";
import { handleQueue } from "@openrin/server/runtime";
import { API_AOT_DISPATCH, API_QUEUE_PLUGIN_IDS } from "../../.rin/generated/api-dispatch.ts";
import { createSqliteD1Mock } from "./d1-mock.ts";
import { createMockTaskQueue, TEST_BUILTIN_PLUGINS } from "./test-plugins.ts";

interface CapturedNotification {
  event: string;
  subject: string;
  text: string;
  html: string;
  payload: Record<string, unknown>;
}

async function setupNotificationTestApp(options?: {
  locale?: "zh-CN" | "zh-TW" | "en" | "ja";
  timezone?: string;
  siteName?: string;
  siteOrigin?: string;
  requireApproval?: boolean;
  channelEvents?: string[];
}) {
  const sqlite = new Database(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  for (const file of [
    "0000_init.sql",
    "0001_moment_translations.sql",
    "0002_entry_translation_order.sql",
    "0003_analytics_timeseries.sql",
    "0004_default_show_untranslated.sql",
    "0005_media_variants.sql",
    "0006_plugin_storage.sql",
    "0007_edge_static_engine.sql",
    "0008_perf_indexes.sql",
    "0011_entry_password.sql",
    "0012_entry_pinned_at.sql",
    "0013_entries_discovery_perf_indexes.sql",
  ]) {
    sqlite.exec(readFileSync(resolve(import.meta.dir, `../../migrations/${file}`), "utf8"));
  }
  for (const plugin of TEST_BUILTIN_PLUGINS) {
    for (const mig of plugin.migrations ?? []) {
      sqlite.exec(mig.sql);
    }
  }

  const now = new Date().toISOString();
  const pwHash = await hashPassword("admin123456");
  sqlite
    .prepare(
      "INSERT INTO users (id, username, display_name, password_hash, role, status, created_at, updated_at) VALUES (1, 'admin', 'Admin', ?, 'admin', 'active', ?, ?)",
    )
    .run(pwHash, now, now);

  const locale = options?.locale ?? "zh-CN";
  const timezone = options?.timezone ?? (locale === "zh-CN" ? "Asia/Shanghai" : "UTC");
  const siteName = options?.siteName ?? "Rin Demo";
  const siteOrigin = options?.siteOrigin ?? "https://blog.example.com";

  sqlite
    .prepare(
      "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, ?, ?)",
    )
    .run("site.initialized", "true", 1, now);
  sqlite
    .prepare(
      "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, ?, ?)",
    )
    .run("cache.epoch", "1", 1, now);
  sqlite
    .prepare(
      "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, ?, ?)",
    )
    .run("site.name", JSON.stringify(siteName), 1, now);
  sqlite
    .prepare(
      "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, ?, ?)",
    )
    .run(
      "i18n.config",
      JSON.stringify({
        defaultLocale: locale,
        enabledLocales: ["zh-CN", "zh-TW", "en", "ja"],
        timezone,
      }),
      1,
      now,
    );
  if (options?.requireApproval) {
    sqlite
      .prepare(
        "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, ?, ?)",
      )
      .run("comments.config", JSON.stringify({ requireApproval: true }), 0, now);
  }

  const channelEventsJson = JSON.stringify(options?.channelEvents ?? ["*"]);
  sqlite
    .prepare(
      `INSERT INTO notification_channels (name, provider_id, enabled, events_json, config_json, templates_json, created_at, updated_at)
       VALUES ('Capture', 'capture', 1, ?, '{}', '{}', ?, ?)`,
    )
    .run(channelEventsJson, now, now);

  const captured: CapturedNotification[] = [];
  const capturePlugin = defineServerPlugin({
    id: "test-capture-notifier",
    name: "Test Capture Notifier",
    defaultEnabled: true,
    inject: { optional: ["notifier"] },
    apply(ctx) {
      ctx.inject(["notifier"], (nCtx) => {
        const notifier = nCtx.require("notifier");
        if (notifier.registerProvider) {
          nCtx.onDispose(
            notifier.registerProvider({
              id: "capture",
              name: "Capture",
              category: "email",
              configSchema: [],
              async send(sendCtx) {
                captured.push({
                  event: sendCtx.event,
                  subject: sendCtx.rendered.subject,
                  text: sendCtx.rendered.text,
                  html: sendCtx.rendered.html,
                  payload: sendCtx.payload,
                });
                return { ok: true };
              },
            }),
          );
        }
      });
    },
  });

  const captureEntry: RegisteredServerPluginEntry = {
    id: capturePlugin.id,
    defaultEnabled: true,
    manifest: {
      id: capturePlugin.id,
      name: capturePlugin.name ?? capturePlugin.id,
      description: "",
      defaultEnabled: true,
      slots: [],
      community: false,
    },
    load: () => capturePlugin,
  };

  const plugins = [...TEST_BUILTIN_PLUGINS, captureEntry];
  const aotDispatch = {
    ...API_AOT_DISPATCH,
    queuePluginIds: [...API_AOT_DISPATCH.queuePluginIds, capturePlugin.id],
  };

  const queue = createMockTaskQueue();
  const env: RinEnv = {
    DB: createSqliteD1Mock(sqlite),
    JWT_SECRET: "notif-test-secret",
    SITE_ORIGIN: siteOrigin,
    TASK_QUEUE: queue.binding,
  };
  const app = createApiApp({ plugins });

  const loginRes = await app.fetch(
    new Request("http://localhost/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "admin123456", mode: "token" }),
    }),
    env,
  );
  const { accessToken } = (await loginRes.json()) as { accessToken: string };
  const adminHeaders = {
    Authorization: `Bearer ${accessToken}`,
    "Content-Type": "application/json",
  };

  async function drainQueue() {
    while (queue.messages.length > 0) {
      const batch = queue.messages.splice(0, queue.messages.length);
      await handleQueue(
        { messages: batch } as unknown as MessageBatch<unknown>,
        env,
        {} as ExecutionContext,
        plugins,
        [],
        undefined,
        aotDispatch,
      );
    }
  }

  return { sqlite, env, app, queue, captured, adminHeaders, drainQueue };
}

describe("Notification Templates & Queue AOT Dispatch (#603)", () => {
  test("AOT api-dispatch includes comments and friends in API_QUEUE_PLUGIN_IDS", () => {
    expect(API_QUEUE_PLUGIN_IDS).toContain("comments");
    expect(API_QUEUE_PLUGIN_IDS).toContain("friends");
    expect(API_QUEUE_PLUGIN_IDS).toContain("entries");
    expect(API_QUEUE_PLUGIN_IDS).toContain("notifications");
  });

  test("comment.created, comment.replied, and comment.pending emit distinct localized zh-CN notifications with UTC+8 time and accurate URLs", async () => {
    const { sqlite, app, env, captured, drainQueue } = await setupNotificationTestApp({
      locale: "zh-CN",
      timezone: "Asia/Shanghai",
      siteName: "Rin 博客",
      siteOrigin: "https://rin.example.com",
      requireApproval: false,
    });
    const now = new Date().toISOString();

    sqlite
      .prepare(
        "INSERT INTO entries (id, slug, type, status, author_id, published_at, created_at, updated_at) VALUES (1, 'edge-guide', 'post', 'published', 1, ?, ?, ?), (2, 'about', 'page', 'published', 1, ?, ?, ?)",
      )
      .run(now, now, now, now, now, now);
    sqlite
      .prepare(
        "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, sort_order, updated_at) VALUES (1, 'zh-CN', '边缘架构指南', '', 'body', '<p>body</p>', 0, ?), (2, 'zh-CN', '关于本站', '', 'about', '<p>about</p>', 0, ?)",
      )
      .run(now, now);

    // 1. Top-level approved comment on post -> comment.created
    const longParentBody = "这是一条非常精彩的文章评论，".repeat(15);
    const resCreated = await app.fetch(
      new Request("http://localhost/v1/comments", {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.121" },
        body: JSON.stringify({
          entryId: 1,
          guestName: "小明",
          content: longParentBody,
        }),
      }),
      env,
    );
    expect(resCreated.status).toBe(201);
    const { comment: parentComment } = (await resCreated.json()) as { comment: { id: number } };

    // 2. Approved reply to parent comment -> comment.replied
    const resReplied = await app.fetch(
      new Request("http://localhost/v1/comments", {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.122" },
        body: JSON.stringify({
          entryId: 1,
          parentId: parentComment.id,
          guestName: "小红",
          content: "完全同意你的看法！",
        }),
      }),
      env,
    );
    expect(resReplied.status).toBe(201);

    // 3. Enable moderation -> pending comment on page -> comment.pending
    sqlite
      .prepare(
        "INSERT OR REPLACE INTO site_settings (key, value_json, is_public, updated_at) VALUES ('comments.config', '{\"requireApproval\":true}', 0, ?)",
      )
      .run(now);
    const resPending = await app.fetch(
      new Request("http://localhost/v1/comments", {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.123" },
        body: JSON.stringify({
          entryId: 2,
          guestName: "访客丙",
          content: "请问关于页面什么时候更新？",
        }),
      }),
      env,
    );
    expect(resPending.status).toBe(201);

    await drainQueue();

    expect(captured).toHaveLength(3);
    const createdNotif = captured.find((n) => n.event === "comment.created")!;
    const repliedNotif = captured.find((n) => n.event === "comment.replied")!;
    const pendingNotif = captured.find((n) => n.event === "comment.pending")!;
    expect(createdNotif).toBeDefined();
    expect(repliedNotif).toBeDefined();
    expect(pendingNotif).toBeDefined();

    // Subjects must all be distinct and localized
    expect(createdNotif.subject).toBe("[Rin 博客] 《边缘架构指南》收到新留言");
    expect(repliedNotif.subject).toBe("[Rin 博客] 《边缘架构指南》收到新回复");
    expect(pendingNotif.subject).toBe("[Rin 博客] 待审核评论：《关于本站》");
    expect(new Set([createdNotif.subject, repliedNotif.subject, pendingNotif.subject]).size).toBe(
      3,
    );

    // Bodies must be distinct, contain accurate URLs, adminUrl, and Asia/Shanghai UTC+8 timestamp
    expect(createdNotif.text).toContain("小明 在《边缘架构指南》留下了新评论：");
    expect(createdNotif.text).toContain("https://rin.example.com/post/edge-guide#comments");
    expect(createdNotif.text).toContain("https://rin.example.com/admin/comments");
    expect(createdNotif.text).toContain("(UTC+8)");

    expect(repliedNotif.text).toContain("小红 回复了 小明 在《边缘架构指南》下的评论：");
    expect(repliedNotif.text).toContain("完全同意你的看法！");
    expect(repliedNotif.text).toContain("https://rin.example.com/post/edge-guide#comments");
    expect(repliedNotif.text).toContain("https://rin.example.com/admin/comments");
    expect(repliedNotif.text).toContain("(UTC+8)");
    expect(String(repliedNotif.payload.parentContent ?? "").length).toBeLessThanOrEqual(121);
    expect(String(repliedNotif.payload.parentContent ?? "")).toEndWith("…");

    expect(pendingNotif.text).toContain("访客丙 在文章《关于本站》提交了一条待审核评论：");
    expect(pendingNotif.text).toContain("https://rin.example.com/admin/comments?status=pending");
    expect(pendingNotif.text).toContain("https://rin.example.com/about#comments");
    expect(pendingNotif.text).toContain("(UTC+8)");
  });

  test("comment events render distinct English templates in en locale", async () => {
    const { sqlite, app, env, captured, drainQueue } = await setupNotificationTestApp({
      locale: "en",
      timezone: "Europe/London",
      siteName: "Rin Journal",
      siteOrigin: "https://rin.example.com/",
      requireApproval: false,
    });
    const now = new Date().toISOString();

    sqlite
      .prepare(
        "INSERT INTO entries (id, slug, type, status, author_id, published_at, created_at, updated_at) VALUES (1, 'hello-world', 'post', 'published', 1, ?, ?, ?)",
      )
      .run(now, now, now);
    sqlite
      .prepare(
        "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, sort_order, updated_at) VALUES (1, 'en', 'Hello World', '', 'body', '<p>body</p>', 0, ?)",
      )
      .run(now);

    const res1 = await app.fetch(
      new Request("http://localhost/v1/comments", {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.124" },
        body: JSON.stringify({ entryId: 1, guestName: "Alice", content: "Nice post!" }),
      }),
      env,
    );
    const { comment: parent } = (await res1.json()) as { comment: { id: number } };

    await app.fetch(
      new Request("http://localhost/v1/comments", {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.125" },
        body: JSON.stringify({
          entryId: 1,
          parentId: parent.id,
          guestName: "Bob",
          content: "Agreed!",
        }),
      }),
      env,
    );

    sqlite
      .prepare(
        "INSERT OR REPLACE INTO site_settings (key, value_json, is_public, updated_at) VALUES ('comments.config', '{\"requireApproval\":true}', 0, ?)",
      )
      .run(now);

    await app.fetch(
      new Request("http://localhost/v1/comments", {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.126" },
        body: JSON.stringify({
          entryId: 1,
          parentId: parent.id,
          guestName: "Charlie",
          content: "Pending reply",
        }),
      }),
      env,
    );

    await drainQueue();

    expect(captured).toHaveLength(3);
    const created = captured.find((n) => n.event === "comment.created")!;
    const replied = captured.find((n) => n.event === "comment.replied")!;
    const pending = captured.find((n) => n.event === "comment.pending")!;

    expect(created.subject).toBe('[Rin Journal] New comment on "Hello World"');
    expect(created.text).toContain('Alice left a new comment on "Hello World":');
    expect(created.text).toContain("https://rin.example.com/post/hello-world#comments");

    expect(replied.subject).toBe('[Rin Journal] New reply on "Hello World"');
    expect(replied.text).toContain('Bob replied to Alice on "Hello World":');

    expect(pending.subject).toBe('[Rin Journal] Comment pending review on "Hello World"');
    expect(pending.text).toContain("https://rin.example.com/admin/comments?status=pending");
    expect(pending.payload.isReply).toBe(true);
    expect(pending.payload.parentAuthor).toBe("Alice");
  });

  test("friend.applied and entry.published render localized zh-CN templates with real titles, URLs, and timestamps", async () => {
    const { app, env, captured, adminHeaders, drainQueue } = await setupNotificationTestApp({
      locale: "zh-CN",
      timezone: "Asia/Shanghai",
      siteName: "Rin 博客",
      siteOrigin: "https://rin.example.com",
      channelEvents: ["*", "entry.published"],
    });

    // 1. Apply for a friend link
    const friendRes = await app.fetch(
      new Request("http://localhost/v1/friends/apply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "星辰笔记",
          description: "记录前端与边缘计算实践",
          siteUrl: "https://star.example.org",
          avatarUrl: "https://star.example.org/avatar.png",
        }),
      }),
      env,
    );
    expect(friendRes.status).toBe(201);

    // 2. Publish a post directly via POST /v1/admin/entries
    const postRes = await app.fetch(
      new Request("http://localhost/v1/admin/entries", {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          slug: "workers-deep-dive",
          type: "post",
          status: "published",
          translations: [
            {
              locale: "zh-CN",
              title: "深入 Cloudflare Workers",
              summary: "边缘实战",
              contentMd: "# Workers",
            },
          ],
        }),
      }),
      env,
    );
    expect(postRes.status).toBe(201);

    // 3. Create a draft page then publish via PUT /v1/admin/entries/:id
    const draftPageRes = await app.fetch(
      new Request("http://localhost/v1/admin/entries", {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          slug: "uses",
          type: "page",
          status: "draft",
          translations: [
            {
              locale: "zh-CN",
              title: "我的设备清单",
              summary: "",
              contentMd: "Laptop",
            },
          ],
        }),
      }),
      env,
    );
    expect(draftPageRes.status).toBe(201);
    const { id: pageId } = (await draftPageRes.json()) as { id: number };

    const publishPageRes = await app.fetch(
      new Request(`http://localhost/v1/admin/entries/${pageId}`, {
        method: "PUT",
        headers: adminHeaders,
        body: JSON.stringify({
          slug: "uses",
          type: "page",
          status: "published",
          translations: [
            {
              locale: "zh-CN",
              title: "我的设备清单",
              summary: "",
              contentMd: "Laptop",
            },
          ],
        }),
      }),
      env,
    );
    expect(publishPageRes.status).toBe(200);

    await drainQueue();

    const friendNotif = captured.find((n) => n.event === "friend.applied")!;
    expect(friendNotif).toBeDefined();
    expect(friendNotif.subject).toBe("[Rin 博客] 收到新的友链申请：星辰笔记");
    expect(friendNotif.text).toContain("星辰笔记 提交了友链申请（待审核）：");
    expect(friendNotif.text).toContain("站点简介：记录前端与边缘计算实践");
    expect(friendNotif.text).toContain("站点地址：https://star.example.org/");
    expect(friendNotif.text).toContain("前往处理：https://rin.example.com/admin/friends");
    expect(friendNotif.text).toContain("(UTC+8)");

    const entryNotifs = captured.filter((n) => n.event === "entry.published");
    expect(entryNotifs).toHaveLength(2);

    const postNotif = entryNotifs.find((n) => n.payload.slug === "workers-deep-dive")!;
    expect(postNotif.subject).toBe("[Rin 博客] 新文章发布：《深入 Cloudflare Workers》");
    expect(postNotif.text).toContain("阅读全文：https://rin.example.com/post/workers-deep-dive");
    expect(postNotif.text).toContain("(UTC+8)");

    const pageNotif = entryNotifs.find((n) => n.payload.slug === "uses")!;
    expect(pageNotif.subject).toBe("[Rin 博客] 新文章发布：《我的设备清单》");
    expect(pageNotif.text).toContain("阅读全文：https://rin.example.com/uses");
    expect(pageNotif.text).toContain("(UTC+8)");
  });

  test("falls back to request origin when env.SITE_ORIGIN is unset (#614)", async () => {
    const { sqlite, app, env, captured, adminHeaders, drainQueue } = await setupNotificationTestApp(
      {
        locale: "en",
        timezone: "UTC",
        siteName: "Workers Blog",
        siteOrigin: "",
        requireApproval: false,
        channelEvents: ["*", "entry.published"],
      },
    );
    const now = new Date().toISOString();
    sqlite
      .prepare(
        "INSERT INTO entries (id, slug, type, status, author_id, published_at, created_at, updated_at) VALUES (1, 'edge-post', 'post', 'published', 1, ?, ?, ?)",
      )
      .run(now, now, now);
    sqlite
      .prepare(
        "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, sort_order, updated_at) VALUES (1, 'en', 'Edge Post', '', 'body', '<p>body</p>', 0, ?)",
      )
      .run(now);

    const commentRes = await app.fetch(
      new Request("https://demo.rin.workers.dev/v1/comments", {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.127" },
        body: JSON.stringify({ entryId: 1, guestName: "Alice", content: "Hello from workers.dev" }),
      }),
      env,
    );
    expect(commentRes.status).toBe(201);

    const friendRes = await app.fetch(
      new Request("https://demo.rin.workers.dev/v1/friends/apply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Peer Blog",
          description: "Edge notes",
          siteUrl: "https://peer.example.org",
          avatarUrl: "https://peer.example.org/avatar.png",
        }),
      }),
      env,
    );
    expect(friendRes.status).toBe(201);

    const entryRes = await app.fetch(
      new Request("https://demo.rin.workers.dev/v1/admin/entries", {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          slug: "launch-day",
          type: "post",
          status: "published",
          translations: [{ locale: "en", title: "Launch Day", summary: "", contentMd: "Hello!" }],
        }),
      }),
      env,
    );
    expect(entryRes.status).toBe(201);

    await drainQueue();

    const commentNotif = captured.find((n) => n.event === "comment.created")!;
    expect(commentNotif.text).toContain("https://demo.rin.workers.dev/post/edge-post#comments");
    expect(commentNotif.text).toContain("https://demo.rin.workers.dev/admin/comments");
    expect(commentNotif.html).toContain('href="https://demo.rin.workers.dev/admin/comments"');

    const friendNotif = captured.find((n) => n.event === "friend.applied")!;
    expect(friendNotif.text).toContain("https://demo.rin.workers.dev/admin/friends");

    const entryNotif = captured.find((n) => n.event === "entry.published")!;
    expect(entryNotif.text).toContain("https://demo.rin.workers.dev/post/launch-day");
  });
});
