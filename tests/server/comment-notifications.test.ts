import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import { createApiApp, type RegisteredServerPluginEntry, type RinEnv } from "@openrin/server";
import { hashPassword } from "@openrin/server/crypto";
import { handleQueue } from "@openrin/server/runtime";
import { API_AOT_DISPATCH } from "../../.rin/generated/api-dispatch.ts";
import { ENTRY_NOTIFICATION_EVENTS } from "../../plugins/entries/src/server/notification-events.ts";
import { createSqliteD1Mock } from "./d1-mock.ts";
import { createMockTaskQueue, TEST_BUILTIN_PLUGINS } from "./test-plugins.ts";

interface CapturedDelivery {
  channelTo: string;
  recipientOverride?: string;
  idempotencyKey?: string;
  event: string;
  subject: string;
  text: string;
  html: string;
  payload: Record<string, unknown>;
}

let testIpSeq = 1;
function nextTestIp(): string {
  const n = testIpSeq++;
  return `198.51.${Math.floor(n / 250) % 250}.${(n % 250) + 1}`;
}

async function setupCommentNotifyApp(options?: {
  locale?: "zh-CN" | "zh-TW" | "en" | "ja";
  adminChannelTo?: string;
  channelEvents?: string[];
  commentsConfig?: Record<string, unknown>;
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
      "INSERT INTO users (id, username, display_name, email, password_hash, role, status, created_at, updated_at) VALUES (1, 'admin', 'Site Owner', 'owner@example.com', ?, 'admin', 'active', ?, ?)",
    )
    .run(pwHash, now, now);

  const locale = options?.locale ?? "zh-CN";
  const settings: Array<[string, string, number]> = [
    ["site.initialized", "true", 1],
    ["cache.epoch", "1", 1],
    ["site.name", JSON.stringify("Rin Blog"), 1],
    [
      "i18n.config",
      JSON.stringify({
        defaultLocale: locale,
        enabledLocales: ["zh-CN", "zh-TW", "en", "ja"],
        timezone: "Asia/Shanghai",
      }),
      1,
    ],
  ];
  if (options?.commentsConfig) {
    settings.push(["comments.config", JSON.stringify(options.commentsConfig), 0]);
  }
  for (const [k, v, pub] of settings) {
    sqlite
      .prepare(
        "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, ?, ?)",
      )
      .run(k, v, pub, now);
  }

  sqlite
    .prepare(
      "INSERT INTO entries (id, slug, type, status, author_id, published_at, created_at, updated_at) VALUES (1, 'hello-rin', 'post', 'published', 1, ?, ?, ?)",
    )
    .run(now, now, now);
  sqlite
    .prepare(
      "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, sort_order, updated_at) VALUES (1, ?, 'Hello Rin', '', 'body', '<p>body</p>', 0, ?)",
    )
    .run(locale, now);

  const adminChannelTo = options?.adminChannelTo ?? "admin-inbox@example.com";
  sqlite
    .prepare(
      `INSERT INTO notification_channels (name, provider_id, enabled, events_json, config_json, templates_json, created_at, updated_at)
       VALUES ('Mail', 'capture-mail', 1, ?, ?, '{}', ?, ?)`,
    )
    .run(
      JSON.stringify(options?.channelEvents ?? ["*"]),
      JSON.stringify({ to: adminChannelTo }),
      now,
      now,
    );

  const captured: CapturedDelivery[] = [];
  const capturePlugin = defineServerPlugin({
    id: "test-capture-mail",
    name: "Test Capture Mail",
    defaultEnabled: true,
    inject: { optional: ["notifier"] },
    apply(ctx) {
      ctx.inject(["notifier"], (nCtx) => {
        const notifier = nCtx.require("notifier");
        if (notifier.registerProvider) {
          nCtx.onDispose(
            notifier.registerProvider({
              id: "capture-mail",
              name: "Capture Mail",
              category: "email",
              configSchema: [],
              async send(sendCtx) {
                captured.push({
                  channelTo: String(sendCtx.channelConfig.to ?? ""),
                  recipientOverride: sendCtx.recipientOverride,
                  idempotencyKey: sendCtx.idempotencyKey,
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
    JWT_SECRET: "comment-notif-test-secret",
    SITE_ORIGIN: "https://rin.example.com",
    TASK_QUEUE: queue.binding,
  };
  const app = createApiApp({ plugins });

  const ip = nextTestIp();
  const nextPublicHeaders = () => ({
    "Content-Type": "application/json",
    "CF-Connecting-IP": nextTestIp(),
  });
  const loginRes = await app.fetch(
    new Request("http://localhost/v1/auth/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "CF-Connecting-IP": ip,
      },
      body: JSON.stringify({ username: "admin", password: "admin123456", mode: "token" }),
    }),
    env,
  );
  expect(loginRes.status).toBe(200);
  const { accessToken } = (await loginRes.json()) as { accessToken: string };
  const adminHeaders = {
    Authorization: `Bearer ${accessToken}`,
    "Content-Type": "application/json",
    "CF-Connecting-IP": ip,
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

  return { sqlite, env, app, captured, adminHeaders, nextPublicHeaders, drainQueue };
}

describe("Notification Triggers & Reader Notices (#619)", () => {
  test("1. Admin posts top-level comment -> 0 notifications", async () => {
    const { app, env, captured, adminHeaders, drainQueue } = await setupCommentNotifyApp();
    const res = await app.fetch(
      new Request("http://localhost/v1/comments", {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({ entryId: 1, content: "Author note" }),
      }),
      env,
    );
    expect(res.status).toBe(201);
    await drainQueue();
    expect(captured).toHaveLength(0);
  });

  test("2. Admin replies to visitor on public route AND admin route -> 0 admin notifications, 1 replyNotice each", async () => {
    const { app, env, captured, adminHeaders, nextPublicHeaders, drainQueue } =
      await setupCommentNotifyApp({
        locale: "zh-CN",
      });

    // Visitor posts top-level comment with email
    const vRes = await app.fetch(
      new Request("http://localhost/v1/comments", {
        method: "POST",
        headers: nextPublicHeaders(),
        body: JSON.stringify({
          entryId: 1,
          guestName: "Alice",
          guestEmail: "alice@example.com",
          content: "Nice post!",
        }),
      }),
      env,
    );
    const { comment: parent } = (await vRes.json()) as { comment: { id: number } };
    await drainQueue();
    expect(captured).toHaveLength(1);
    expect(captured[0]!.event).toBe("comment.created");
    captured.length = 0;

    // 2a. Admin replies via public route
    const pubReply = await app.fetch(
      new Request("http://localhost/v1/comments", {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          entryId: 1,
          parentId: parent.id,
          content: "Thank you Alice!",
        }),
      }),
      env,
    );
    expect(pubReply.status).toBe(201);
    const { comment: pubReplyDto } = (await pubReply.json()) as { comment: { id: number } };
    await drainQueue();

    expect(captured).toHaveLength(1);
    expect(captured[0]!.event).toBe("comment.replyNotice");
    expect(captured[0]!.recipientOverride).toBe("alice@example.com");
    expect(captured[0]!.idempotencyKey).toBe(`comment-reply-${pubReplyDto.id}-alice@example.com`);
    expect(captured[0]!.subject).toBe("你的评论收到了回复 · Hello Rin");
    expect(captured[0]!.text).toContain("Site Owner");
    expect(captured[0]!.text).toContain("Nice post!");
    expect(captured[0]!.text).toContain("Thank you Alice!");
    expect(captured[0]!.text).toContain(
      `https://rin.example.com/post/hello-rin#comment-${pubReplyDto.id}`,
    );
    captured.length = 0;

    // 2b. Admin replies via admin route
    const admReply = await app.fetch(
      new Request("http://localhost/v1/admin/comments", {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          entryId: 1,
          parentId: parent.id,
          content: "Follow-up from admin panel!",
          status: "approved",
        }),
      }),
      env,
    );
    expect(admReply.status).toBe(201);
    const { comment: admReplyDto } = (await admReply.json()) as { comment: { id: number } };
    await drainQueue();

    expect(captured).toHaveLength(1);
    expect(captured[0]!.event).toBe("comment.replyNotice");
    expect(captured[0]!.recipientOverride).toBe("alice@example.com");
    expect(captured[0]!.idempotencyKey).toBe(`comment-reply-${admReplyDto.id}-alice@example.com`);
  });

  test("3. Visitor 1 replies to Visitor 2 (auto-approved) -> 1 admin comment.replied + 1 reader comment.replyNotice", async () => {
    const { app, env, captured, nextPublicHeaders, drainQueue } = await setupCommentNotifyApp({
      locale: "en",
    });

    const r1 = await app.fetch(
      new Request("http://localhost/v1/comments", {
        method: "POST",
        headers: nextPublicHeaders(),
        body: JSON.stringify({
          entryId: 1,
          guestName: "Alice",
          guestEmail: "alice@example.com",
          content: "First question",
        }),
      }),
      env,
    );
    const { comment: c1 } = (await r1.json()) as { comment: { id: number } };
    await drainQueue();
    captured.length = 0;

    const r2 = await app.fetch(
      new Request("http://localhost/v1/comments", {
        method: "POST",
        headers: nextPublicHeaders(),
        body: JSON.stringify({
          entryId: 1,
          parentId: c1.id,
          guestName: "Bob",
          guestEmail: "bob@example.com",
          content: "Here is the answer!",
        }),
      }),
      env,
    );
    const { comment: c2 } = (await r2.json()) as { comment: { id: number } };
    await drainQueue();

    expect(captured).toHaveLength(2);
    const adminMsg = captured.find((m) => m.event === "comment.replied")!;
    const readerMsg = captured.find((m) => m.event === "comment.replyNotice")!;
    expect(adminMsg).toBeDefined();
    expect(adminMsg.recipientOverride).toBeUndefined();
    expect(readerMsg).toBeDefined();
    expect(readerMsg.recipientOverride).toBe("alice@example.com");
    expect(readerMsg.idempotencyKey).toBe(`comment-reply-${c2.id}-alice@example.com`);
    expect(readerMsg.subject).toBe("New reply to your comment · Hello Rin");
    expect(readerMsg.text).toContain(`https://rin.example.com/post/hello-rin#comment-${c2.id}`);
  });

  test("4. Visitor self-replies (same email) -> 1 admin comment.replied, 0 reader reply emails", async () => {
    const { app, env, captured, nextPublicHeaders, drainQueue } = await setupCommentNotifyApp();
    const r1 = await app.fetch(
      new Request("http://localhost/v1/comments", {
        method: "POST",
        headers: nextPublicHeaders(),
        body: JSON.stringify({
          entryId: 1,
          guestName: "Alice",
          guestEmail: "Alice@Example.com",
          content: "Original",
        }),
      }),
      env,
    );
    const { comment: c1 } = (await r1.json()) as { comment: { id: number } };
    await drainQueue();
    captured.length = 0;

    await app.fetch(
      new Request("http://localhost/v1/comments", {
        method: "POST",
        headers: nextPublicHeaders(),
        body: JSON.stringify({
          entryId: 1,
          parentId: c1.id,
          guestName: "Alice",
          guestEmail: "alice@example.com",
          content: "Adding a PS",
        }),
      }),
      env,
    );
    await drainQueue();

    expect(captured).toHaveLength(1);
    expect(captured[0]!.event).toBe("comment.replied");
  });

  test("5. Visitor replies to Admin (user role OR admin channel email) -> 1 admin comment.replied, 0 duplicate reader emails", async () => {
    const { app, env, captured, adminHeaders, nextPublicHeaders, drainQueue } =
      await setupCommentNotifyApp({
        adminChannelTo: "admin-inbox@example.com",
      });

    // 5a. Admin posts a comment (user role = admin)
    const aRes = await app.fetch(
      new Request("http://localhost/v1/comments", {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({ entryId: 1, content: "Admin comment" }),
      }),
      env,
    );
    const { comment: adminComment } = (await aRes.json()) as { comment: { id: number } };
    await drainQueue();
    expect(captured).toHaveLength(0);

    await app.fetch(
      new Request("http://localhost/v1/comments", {
        method: "POST",
        headers: nextPublicHeaders(),
        body: JSON.stringify({
          entryId: 1,
          parentId: adminComment.id,
          guestName: "Bob",
          guestEmail: "bob@example.com",
          content: "Replying to admin user",
        }),
      }),
      env,
    );
    await drainQueue();
    expect(captured).toHaveLength(1);
    expect(captured[0]!.event).toBe("comment.replied");
    captured.length = 0;

    // 5b. Guest whose email matches admin channel `to`
    const gRes = await app.fetch(
      new Request("http://localhost/v1/comments", {
        method: "POST",
        headers: nextPublicHeaders(),
        body: JSON.stringify({
          entryId: 1,
          guestName: "Owner Guest",
          guestEmail: "admin-inbox@example.com",
          content: "Guest using admin inbox",
        }),
      }),
      env,
    );
    const { comment: guestAdminComment } = (await gRes.json()) as { comment: { id: number } };
    await drainQueue();
    captured.length = 0;

    await app.fetch(
      new Request("http://localhost/v1/comments", {
        method: "POST",
        headers: nextPublicHeaders(),
        body: JSON.stringify({
          entryId: 1,
          parentId: guestAdminComment.id,
          guestName: "Bob",
          guestEmail: "bob@example.com",
          content: "Replying to admin channel email",
        }),
      }),
      env,
    );
    await drainQueue();
    expect(captured).toHaveLength(1);
    expect(captured[0]!.event).toBe("comment.replied");
  });

  test("6 & 7. Pending comment -> comment.pending only; single & batch approval send approvedNotice + replyNotice; re-edit sends 0", async () => {
    const { app, env, captured, adminHeaders, nextPublicHeaders, drainQueue } =
      await setupCommentNotifyApp({
        locale: "zh-CN",
        commentsConfig: { requireApproval: true }, // omit notifyOn* to verify default true!
      });

    // Seed an approved parent comment from Alice via admin route
    const pRes = await app.fetch(
      new Request("http://localhost/v1/admin/comments", {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          entryId: 1,
          guestName: "Alice",
          guestEmail: "alice@example.com",
          content: "Parent comment",
          status: "approved",
        }),
      }),
      env,
    );
    const { comment: parent } = (await pRes.json()) as { comment: { id: number } };
    await drainQueue();
    expect(captured).toHaveLength(0);

    // 6. Visitor Bob submits pending reply -> ONLY admin comment.pending, 0 reader emails
    const pendingRes1 = await app.fetch(
      new Request("http://localhost/v1/comments", {
        method: "POST",
        headers: nextPublicHeaders(),
        body: JSON.stringify({
          entryId: 1,
          parentId: parent.id,
          guestName: "Bob",
          guestEmail: "bob@example.com",
          content: "Pending reply #1",
        }),
      }),
      env,
    );
    const { comment: pending1 } = (await pendingRes1.json()) as { comment: { id: number } };
    await drainQueue();

    expect(captured).toHaveLength(1);
    expect(captured[0]!.event).toBe("comment.pending");
    captured.length = 0;

    // 7a. Admin approves pending1 via PATCH -> 1 approvedNotice (Bob) + 1 replyNotice (Alice)
    const patchRes = await app.fetch(
      new Request(`http://localhost/v1/admin/comments/${pending1.id}`, {
        method: "PATCH",
        headers: adminHeaders,
        body: JSON.stringify({ status: "approved" }),
      }),
      env,
    );
    expect(patchRes.status).toBe(200);
    await drainQueue();

    expect(captured).toHaveLength(2);
    const approvedNotice = captured.find((m) => m.event === "comment.approvedNotice")!;
    const replyNotice = captured.find((m) => m.event === "comment.replyNotice")!;
    expect(approvedNotice.recipientOverride).toBe("bob@example.com");
    expect(approvedNotice.idempotencyKey).toBe(`comment-approved-${pending1.id}-bob@example.com`);
    expect(approvedNotice.subject).toBe("你的评论已通过审核 · Hello Rin");
    expect(approvedNotice.text).toContain(
      `https://rin.example.com/post/hello-rin#comment-${pending1.id}`,
    );
    expect(replyNotice.recipientOverride).toBe("alice@example.com");
    expect(replyNotice.idempotencyKey).toBe(`comment-reply-${pending1.id}-alice@example.com`);
    captured.length = 0;

    // Re-editing already-approved comment sends 0 emails
    const reEditRes = await app.fetch(
      new Request(`http://localhost/v1/admin/comments/${pending1.id}`, {
        method: "PATCH",
        headers: adminHeaders,
        body: JSON.stringify({ status: "approved", content: "Edited approved reply" }),
      }),
      env,
    );
    expect(reEditRes.status).toBe(200);
    await drainQueue();
    expect(captured).toHaveLength(0);

    // 7b. Batch approve pending reply #2 + already-approved pending1 -> ONLY pending2 triggers emails
    const pendingRes2 = await app.fetch(
      new Request("http://localhost/v1/comments", {
        method: "POST",
        headers: nextPublicHeaders(),
        body: JSON.stringify({
          entryId: 1,
          parentId: parent.id,
          guestName: "Carol",
          guestEmail: "carol@example.com",
          content: "Pending reply #2",
        }),
      }),
      env,
    );
    const { comment: pending2 } = (await pendingRes2.json()) as { comment: { id: number } };
    await drainQueue();
    captured.length = 0;

    const batchRes = await app.fetch(
      new Request("http://localhost/v1/admin/comments/batch", {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({ ids: [pending1.id, pending2.id], action: "approve" }),
      }),
      env,
    );
    expect(batchRes.status).toBe(200);
    await drainQueue();

    expect(captured).toHaveLength(2);
    expect(captured.find((m) => m.event === "comment.approvedNotice")?.recipientOverride).toBe(
      "carol@example.com",
    );
    expect(captured.find((m) => m.event === "comment.replyNotice")?.recipientOverride).toBe(
      "alice@example.com",
    );
  });

  test("8. Respects notifyOnReply and notifyOnApproval toggles independently", async () => {
    const { sqlite, app, env, captured, adminHeaders, nextPublicHeaders, drainQueue } =
      await setupCommentNotifyApp({
        commentsConfig: { requireApproval: true, notifyOnReply: false, notifyOnApproval: true },
      });
    const now = new Date().toISOString();

    const pRes = await app.fetch(
      new Request("http://localhost/v1/admin/comments", {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          entryId: 1,
          guestName: "Alice",
          guestEmail: "alice@example.com",
          content: "Parent",
          status: "approved",
        }),
      }),
      env,
    );
    const { comment: parent } = (await pRes.json()) as { comment: { id: number } };

    // Pending reply with notifyOnReply=false, notifyOnApproval=true -> only approvedNotice
    const c1Res = await app.fetch(
      new Request("http://localhost/v1/comments", {
        method: "POST",
        headers: nextPublicHeaders(),
        body: JSON.stringify({
          entryId: 1,
          parentId: parent.id,
          guestName: "Bob",
          guestEmail: "bob@example.com",
          content: "Reply 1",
        }),
      }),
      env,
    );
    const { comment: c1 } = (await c1Res.json()) as { comment: { id: number } };
    await drainQueue();
    captured.length = 0;

    await app.fetch(
      new Request(`http://localhost/v1/admin/comments/${c1.id}`, {
        method: "PATCH",
        headers: adminHeaders,
        body: JSON.stringify({ status: "approved" }),
      }),
      env,
    );
    await drainQueue();
    expect(captured).toHaveLength(1);
    expect(captured[0]!.event).toBe("comment.approvedNotice");
    expect(captured[0]!.recipientOverride).toBe("bob@example.com");
    captured.length = 0;

    // Flip to notifyOnReply=true, notifyOnApproval=false -> only replyNotice
    sqlite
      .prepare(
        "INSERT OR REPLACE INTO site_settings (key, value_json, is_public, updated_at) VALUES ('comments.config', ?, 0, ?)",
      )
      .run(
        JSON.stringify({ requireApproval: true, notifyOnReply: true, notifyOnApproval: false }),
        now,
      );

    const c2Res = await app.fetch(
      new Request("http://localhost/v1/comments", {
        method: "POST",
        headers: nextPublicHeaders(),
        body: JSON.stringify({
          entryId: 1,
          parentId: parent.id,
          guestName: "Carol",
          guestEmail: "carol@example.com",
          content: "Reply 2",
        }),
      }),
      env,
    );
    const { comment: c2 } = (await c2Res.json()) as { comment: { id: number } };
    await drainQueue();
    captured.length = 0;

    await app.fetch(
      new Request(`http://localhost/v1/admin/comments/${c2.id}`, {
        method: "PATCH",
        headers: adminHeaders,
        body: JSON.stringify({ status: "approved" }),
      }),
      env,
    );
    await drainQueue();
    expect(captured).toHaveLength(1);
    expect(captured[0]!.event).toBe("comment.replyNotice");
    expect(captured[0]!.recipientOverride).toBe("alice@example.com");
  });

  test("9. entry.published has optInOnly: true — skipped on wildcard ['*'], fires when explicitly subscribed", async () => {
    const entryDef = ENTRY_NOTIFICATION_EVENTS.find((e) => e.id === "entry.published");
    expect(entryDef?.optInOnly).toBe(true);

    // Wildcard ['*'] does NOT fire entry.published
    const wildcard = await setupCommentNotifyApp({ channelEvents: ["*"] });
    const res1 = await wildcard.app.fetch(
      new Request("http://localhost/v1/admin/entries", {
        method: "POST",
        headers: wildcard.adminHeaders,
        body: JSON.stringify({
          slug: "optin-post",
          type: "post",
          status: "published",
          translations: [{ locale: "zh-CN", title: "Opt-in Post", summary: "", contentMd: "hi" }],
        }),
      }),
      wildcard.env,
    );
    expect(res1.status).toBe(201);
    await wildcard.drainQueue();
    expect(wildcard.captured.filter((m) => m.event === "entry.published")).toHaveLength(0);

    // Explicit ['entry.published'] DOES fire entry.published
    const explicit = await setupCommentNotifyApp({ channelEvents: ["entry.published"] });
    const res2 = await explicit.app.fetch(
      new Request("http://localhost/v1/admin/entries", {
        method: "POST",
        headers: explicit.adminHeaders,
        body: JSON.stringify({
          slug: "explicit-post",
          type: "post",
          status: "published",
          translations: [
            { locale: "zh-CN", title: "Explicit Post", summary: "", contentMd: "hello" },
          ],
        }),
      }),
      explicit.env,
    );
    expect(res2.status).toBe(201);
    await explicit.drainQueue();
    expect(explicit.captured.filter((m) => m.event === "entry.published")).toHaveLength(1);
  });
});
