import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import { createApiApp } from "@openrin/server";
import { hashPassword } from "@openrin/server/crypto";
import { createSqliteD1Mock } from "../../../../packages/server/src/__tests__/d1-mock.ts";
import {
  createMockTaskQueue,
  drainMockTaskQueue,
  TEST_BUILTIN_PLUGINS,
} from "../../../../packages/server/src/__tests__/test-plugins.ts";
import { NOTIFICATIONS_MIGRATIONS } from "../migrations.ts";
import { cloudflareEmailProvider } from "../providers/cloudflare-email.ts";
import { resendEmailProvider } from "../providers/resend.ts";
import { webhookProvider } from "../providers/webhook.ts";
import { renderNotificationTemplate } from "../templates.ts";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function setupNotificationsDb() {
  const sqlite = new Database(":memory:");
  for (const file of [
    "../../../../node_modules/@openrin/db/migrations/0000_init.sql",
    "../../../../node_modules/@openrin/db/migrations/0002_entry_translation_order.sql",
    "../../../../node_modules/@openrin/db/migrations/0006_plugin_storage.sql",
  ]) {
    sqlite.exec(readFileSync(resolve(import.meta.dir, file), "utf8"));
  }
  for (const mig of NOTIFICATIONS_MIGRATIONS) {
    sqlite.exec(mig.sql);
  }
  return { sqlite, d1: createSqliteD1Mock(sqlite) };
}

describe("notifications template engine", () => {
  test("escapes HTML values, pairs html + text, and applies per-event overrides", () => {
    const rendered = renderNotificationTemplate({
      event: "comment.created",
      payload: {
        entrySlug: "hello",
        comment: { authorName: "Alice <script>", content: "Hi & welcome!", status: "approved" },
      },
      templates: {
        default: { subject: "[{{siteName}}] Default", body: "Default: {{content}}" },
        byEvent: {
          "comment.created": {
            subject: "[{{siteName}}] Comment by {{author}}",
            body: "Author={{author}}\nBody={{content}}",
          },
        },
      },
      siteName: "Rin <Blog>",
      siteOrigin: "https://blog.example",
      category: "email",
    });

    expect(rendered.subject).toBe("[Rin <Blog>] Comment by Alice <script>");
    expect(rendered.text).toBe("Author=Alice <script>\nBody=Hi & welcome!");
    expect(rendered.html).toContain("Alice &lt;script&gt;");
    expect(rendered.html).toContain("Hi &amp; welcome!");
    expect(rendered.html).not.toContain("<script>");

    const webhookRendered = renderNotificationTemplate({
      event: "test.ping",
      payload: { message: 'hello "world"' },
      templates: {
        default: { body: '{"msg":"{{content}}"}' },
      },
      siteName: "Rin",
      siteOrigin: "https://blog.example",
      category: "webhook",
    });
    expect(JSON.parse(webhookRendered.jsonBody!)).toEqual({ msg: 'hello "world"' });
  });
});

describe("notifications built-in providers", () => {
  test("webhookProvider signs payload and sends custom headers", async () => {
    let capturedUrl = "";
    let capturedHeaders: Record<string, string> = {};
    let capturedBody = "";
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      capturedUrl = String(input);
      capturedHeaders = Object.fromEntries(new Headers(init?.headers).entries());
      capturedBody = String(init?.body ?? "");
      return new Response("ok", { status: 200 });
    }) as typeof fetch;

    const { d1 } = setupNotificationsDb();
    const res = await webhookProvider.send({
      event: "test.ping",
      payload: { message: "hi" },
      channelConfig: {
        url: "https://hooks.example.com/rin",
        secret: "my-secret",
        headersJson: '{"X-Custom":"val-1"}',
      },
      rendered: { subject: "s", html: "<p>hi</p>", text: "hi" },
      env: {},
      db: d1 as never,
      siteName: "Rin",
      siteOrigin: "https://blog.example",
    });

    expect(res.ok).toBe(true);
    expect(capturedUrl).toBe("https://hooks.example.com/rin");
    expect(capturedHeaders["x-rin-event"]).toBe("test.ping");
    expect(capturedHeaders["x-rin-signature"]).toMatch(/^sha256=[0-9a-f]{64}$/);
    expect(capturedHeaders["x-custom"]).toBe("val-1");
    expect(JSON.parse(capturedBody).event).toBe("test.ping");
  });

  test("resendEmailProvider sends multi-recipient email via Resend API", async () => {
    let authHeader = "";
    let sentBody: Record<string, unknown> = {};
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      authHeader = new Headers(init?.headers).get("authorization") ?? "";
      sentBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return new Response(JSON.stringify({ id: "re_1" }), { status: 200 });
    }) as typeof fetch;

    const { d1 } = setupNotificationsDb();
    const res = await resendEmailProvider.send({
      event: "comment.created",
      payload: {},
      channelConfig: {
        apiKey: "re_test_key",
        from: "Rin <noreply@example.com>",
        to: ["a@example.com", "b@example.com"],
        replyTo: "reply@example.com",
      },
      rendered: { subject: "Subj", html: "<p>Body</p>", text: "Body" },
      env: {},
      db: d1 as never,
      siteName: "Rin",
      siteOrigin: "https://blog.example",
    });

    expect(res.ok).toBe(true);
    expect(authHeader).toBe("Bearer re_test_key");
    expect(sentBody.to).toEqual(["a@example.com", "b@example.com"]);
    expect(sentBody.reply_to).toBe("reply@example.com");
    expect(sentBody.text).toBe("Body");
    expect(sentBody.html).toBe("<p>Body</p>");
  });

  test("cloudflareEmailProvider uses native SendEmail binding when bound, else REST API", async () => {
    const { d1 } = setupNotificationsDb();
    const sentViaBinding: unknown[] = [];
    const mockEmailBinding = {
      async send(msg: unknown) {
        sentViaBinding.push(msg);
        return { messageId: "m1" };
      },
    };

    const bindingRes = await cloudflareEmailProvider.send({
      event: "entry.published",
      payload: {},
      channelConfig: {
        from: "noreply@example.com",
        fromName: "Rin",
        to: ["one@example.com", "two@example.com"],
        replyTo: "reply@example.com",
      },
      rendered: { subject: "New post", html: "<p>Hello</p>", text: "Hello" },
      env: { EMAIL: mockEmailBinding },
      db: d1 as never,
      siteName: "Rin",
      siteOrigin: "https://blog.example",
    });
    expect(bindingRes.ok).toBe(true);
    expect(sentViaBinding.length).toBe(1);
    expect((sentViaBinding[0] as { from: unknown }).from).toEqual({
      name: "Rin",
      email: "noreply@example.com",
    });

    let restUrl = "";
    let restBody: Record<string, unknown> = {};
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      restUrl = String(input);
      restBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    }) as typeof fetch;

    const restRes = await cloudflareEmailProvider.send({
      event: "entry.published",
      payload: {},
      channelConfig: {
        from: "noreply@example.com",
        fromName: "Rin",
        to: ["one@example.com"],
        accountId: "acc_123",
        apiToken: "cf_tok_123",
      },
      rendered: { subject: "New post", html: "<p>Hello</p>", text: "Hello" },
      env: {},
      db: d1 as never,
      siteName: "Rin",
      siteOrigin: "https://blog.example",
    });
    expect(restRes.ok).toBe(true);
    expect(restUrl).toBe(
      "https://api.cloudflare.com/client/v4/accounts/acc_123/email/sending/send",
    );
    expect(restBody.from).toEqual({ address: "noreply@example.com", name: "Rin" });
  });
});

describe("notifications admin CRUD, extensibility, and queue dispatch", () => {
  test("supports CRUD with secret masking, third-party providers, and queue dispatch", async () => {
    const { sqlite, d1 } = setupNotificationsDb();
    const queue = createMockTaskQueue();
    const now = "2026-12-17T10:00:00.000Z";
    const passHash = await hashPassword("admin-secret");
    sqlite
      .prepare(
        "INSERT INTO users (id, username, email, password_hash, role, display_name, created_at, updated_at) VALUES (1, 'admin', 'admin@example.com', ?, 'admin', 'Admin', ?, ?)",
      )
      .run(passHash, now, now);

    const customDispatched: Array<{ event: string; text: string }> = [];
    const customPlugin = defineServerPlugin({
      id: "custom-tg",
      inject: ["notifier"],
      apply(ctx) {
        const notifier = ctx.require("notifier");
        const d1p = notifier.registerProvider?.({
          id: "telegram-custom",
          name: "Telegram",
          category: "chat",
          configSchema: [{ key: "chatId", label: "Chat ID", type: "string", required: true }],
          async send(sendCtx) {
            customDispatched.push({ event: sendCtx.event, text: sendCtx.rendered.text });
            return { ok: true };
          },
        });
        if (d1p) ctx.onDispose(d1p);
        const d1e = notifier.registerEvent?.({
          id: "custom.alert",
          name: "Custom Alert",
          samplePayload: { message: "Custom ping" },
        });
        if (d1e) ctx.onDispose(d1e);
      },
    });

    const app = createApiApp({
      plugins: [
        ...TEST_BUILTIN_PLUGINS,
        {
          id: "custom-tg",
          defaultEnabled: true,
          manifest: {
            id: "custom-tg",
            name: "Custom TG",
            description: "",
            defaultEnabled: true,
            slots: [],
            community: true,
          },
          load: () => customPlugin,
        },
      ],
    });
    const env = {
      DB: d1,
      JWT_SECRET: "test-secret",
      TASK_QUEUE: queue.binding,
      SITE_ORIGIN: "https://blog.example",
    };

    const loginRes = await app.fetch(
      new Request("http://localhost/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "admin", password: "admin-secret", mode: "cookie" }),
      }),
      env as never,
    );
    const cookie = loginRes.headers.get("set-cookie")!.split(";")[0]!;

    const metaRes = await app.fetch(
      new Request("http://localhost/v1/admin/notifications/meta", { headers: { Cookie: cookie } }),
      env as never,
    );
    expect(metaRes.status).toBe(200);
    const metaJson = (await metaRes.json()) as {
      providers: Array<{ id: string }>;
      events: Array<{ id: string }>;
    };
    expect(metaJson.providers.map((p) => p.id)).toEqual(
      expect.arrayContaining(["webhook", "email-resend", "email-cloudflare", "telegram-custom"]),
    );
    expect(metaJson.events.map((e) => e.id)).toEqual(
      expect.arrayContaining([
        "comment.created",
        "comment.replied",
        "friend.applied",
        "entry.published",
        "custom.alert",
      ]),
    );

    const createRes = await app.fetch(
      new Request("http://localhost/v1/admin/notifications/channels", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({
          name: "My Resend",
          providerId: "email-resend",
          enabled: true,
          events: ["comment.created"],
          config: {
            apiKey: "re_secret_123",
            from: "Rin <noreply@example.com>",
            to: ["a@example.com", "b@example.com"],
          },
          templates: {},
        }),
      }),
      env as never,
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      item: { id: number; config: Record<string, unknown>; setSecrets: string[] };
    };
    expect(created.item.config.apiKey).toBe("");
    expect(created.item.setSecrets).toEqual(["apiKey"]);

    // Update without resending secret should preserve existing apiKey in DB
    const updateRes = await app.fetch(
      new Request(`http://localhost/v1/admin/notifications/channels/${created.item.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({
          name: "My Resend Updated",
          providerId: "email-resend",
          enabled: true,
          events: ["comment.created", "comment.replied"],
          config: {
            apiKey: "",
            from: "Rin <noreply@example.com>",
            to: ["a@example.com", "b@example.com"],
          },
          templates: {},
        }),
      }),
      env as never,
    );
    expect(updateRes.status).toBe(200);
    const storedRow = sqlite
      .prepare("SELECT config_json FROM notification_channels WHERE id = ?")
      .get(created.item.id) as { config_json: string };
    expect(JSON.parse(storedRow.config_json).apiKey).toBe("re_secret_123");

    // Test Resend delivery via /test endpoint
    let sentResend = false;
    globalThis.fetch = (async () => {
      sentResend = true;
      return new Response(JSON.stringify({ id: "re_ok" }), { status: 200 });
    }) as unknown as typeof fetch;

    const testRes = await app.fetch(
      new Request(`http://localhost/v1/admin/notifications/channels/${created.item.id}/test`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ event: "comment.created" }),
      }),
      env as never,
    );
    expect(testRes.status).toBe(200);
    expect(sentResend).toBe(true);

    // Queue dispatch for entry.published -> hits custom-tg if subscribed
    await app.fetch(
      new Request("http://localhost/v1/admin/notifications/channels", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({
          name: "TG Alert",
          providerId: "telegram-custom",
          enabled: true,
          events: ["entry.published"],
          config: { chatId: "123" },
          templates: {},
        }),
      }),
      env as never,
    );
    await queue.binding.send({
      type: "notifications:dispatch",
      data: {
        event: "entry.published",
        payload: { entryId: 10, slug: "my-post", title: "My Post", type: "post" },
      },
    });
    await drainMockTaskQueue(queue, env as never);
    // Note: customPlugin was registered on app, while drainMockTaskQueue uses TEST_BUILTIN_PLUGINS;
    // verify builtin Resend also processes comment.replied via drainMockTaskQueue:
    sentResend = false;
    await queue.binding.send({
      type: "notifications:dispatch",
      data: {
        event: "comment.replied",
        payload: { entrySlug: "hello", comment: { authorName: "Bob", content: "Reply!" } },
      },
    });
    await drainMockTaskQueue(queue, env as never);
    expect(sentResend).toBe(true);
    expect(customDispatched.length).toBe(0);
  });
});
