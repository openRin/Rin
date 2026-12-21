import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createApiApp, type RinEnv } from "@openrin/server";
import { hashPassword } from "@openrin/server/crypto";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import { TEST_BUILTIN_PLUGINS } from "../../../../tests/server/test-plugins.ts";
import {
  DEFAULT_COMMENTS_CONFIG,
  DEFAULT_COMMENTS_COOLDOWN_SECONDS,
  normalizeCommentsConfig,
} from "../server/settings.ts";

async function setupCooldownApp(
  commentsConfig?: Record<string, unknown>,
  extraEnv?: Partial<RinEnv>,
) {
  const sqlite = new Database(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  for (const file of [
    "0000_init.sql",
    "0001_moment_translations.sql",
    "0002_entry_translation_order.sql",
    "0006_plugin_storage.sql",
    "0011_entry_password.sql",
  ]) {
    sqlite.exec(readFileSync(resolve(import.meta.dir, `../../../../migrations/${file}`), "utf8"));
  }

  const now = new Date().toISOString();
  const pwHash = await hashPassword("admin123456");
  sqlite
    .prepare(
      "INSERT INTO users (id, username, display_name, email, password_hash, role, status, created_at, updated_at) VALUES (1, 'admin', 'Admin', 'admin@example.com', ?, 'admin', 'active', ?, ?)",
    )
    .run(pwHash, now, now);

  const settings: Array<[string, string, number]> = [
    ["site.initialized", "true", 1],
    ["cache.epoch", "1", 1],
    ["modules.states", JSON.stringify({ comments: true }), 1],
  ];
  if (commentsConfig) {
    settings.push(["comments.config", JSON.stringify(commentsConfig), 0]);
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
      "INSERT INTO entries (id, slug, type, status, author_id, published_at, created_at, updated_at) VALUES (1, 'cooldown-post', 'post', 'published', 1, ?, ?, ?)",
    )
    .run(now, now, now);
  sqlite
    .prepare(
      "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, sort_order, updated_at) VALUES (1, 'en', 'Cooldown Post', '', 'body', '<p>body</p>', 0, ?)",
    )
    .run(now);

  const env: RinEnv = {
    DB: createSqliteD1Mock(sqlite),
    JWT_SECRET: "comment-cooldown-test-secret",
    ...extraEnv,
  };
  const app = createApiApp({ plugins: TEST_BUILTIN_PLUGINS });

  const loginRes = await app.fetch(
    new Request("https://rin.example/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.1" },
      body: JSON.stringify({ username: "admin", password: "admin123456", mode: "token" }),
    }),
    env,
  );
  expect(loginRes.status).toBe(200);
  const { accessToken } = (await loginRes.json()) as { accessToken: string };

  return {
    app,
    env,
    adminToken: accessToken,
    postComment(body: Record<string, unknown>, headers: Record<string, string> = {}) {
      return app.fetch(
        new Request("https://rin.example/v1/comments", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...headers,
          },
          body: JSON.stringify({ entryId: 1, ...body }),
        }),
        env,
      );
    },
  };
}

describe("comment cooldown (#629)", () => {
  test("normalizeCommentsConfig defaults cooldownSeconds to 20 and clamps 0..3600", () => {
    expect(DEFAULT_COMMENTS_CONFIG.cooldownSeconds).toBe(DEFAULT_COMMENTS_COOLDOWN_SECONDS);
    expect(DEFAULT_COMMENTS_COOLDOWN_SECONDS).toBe(20);
    expect(normalizeCommentsConfig(undefined).cooldownSeconds).toBe(20);
    expect(normalizeCommentsConfig({ cooldownSeconds: 0 }).cooldownSeconds).toBe(0);
    expect(normalizeCommentsConfig({ cooldownSeconds: -5 }).cooldownSeconds).toBe(0);
    expect(normalizeCommentsConfig({ cooldownSeconds: 45.9 }).cooldownSeconds).toBe(45);
    expect(normalizeCommentsConfig({ cooldownSeconds: 9999 }).cooldownSeconds).toBe(3600);
    expect(
      normalizeCommentsConfig({ cooldownSeconds: "120" as unknown as number }).cooldownSeconds,
    ).toBe(120);
    expect(
      normalizeCommentsConfig({ cooldownSeconds: "" as unknown as number }).cooldownSeconds,
    ).toBe(20);
  });

  test("default 20s cooldown blocks a second guest comment from the same IP with 429 + Retry-After when RATE_LIMITER is bound", async () => {
    const seen = new Set<string>();
    const rateLimiter = {
      limit: async ({ key }: { key: string }) => {
        if (key.startsWith("comments:cooldown:")) {
          if (seen.has(key)) return { success: false };
          seen.add(key);
        }
        return { success: true };
      },
    } as unknown as NonNullable<RinEnv["RATE_LIMITER"]>;
    const { postComment } = await setupCooldownApp(undefined, { RATE_LIMITER: rateLimiter });

    const first = await postComment(
      { guestName: "Alice", content: "First comment" },
      { "CF-Connecting-IP": "198.51.100.10", "Accept-Language": "en" },
    );
    expect(first.status).toBe(201);

    const second = await postComment(
      { guestName: "Alice", content: "Second comment too fast" },
      { "CF-Connecting-IP": "198.51.100.10", "Accept-Language": "en" },
    );
    expect(second.status).toBe(429);
    const retryAfter = Number(second.headers.get("Retry-After"));
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(20);
    const body = (await second.json()) as {
      error: { code: string; messageKey: string; message: string };
    };
    expect(body.error.code).toBe("RATE_LIMITED");
    expect(body.error.messageKey).toBe("comments.cooldownActive");
    expect(body.error.message).toContain("Please wait");

    // Localized zh-CN response
    const thirdZh = await postComment(
      { guestName: "Alice", content: "Third comment" },
      { "CF-Connecting-IP": "198.51.100.10", "Accept-Language": "zh-CN" },
    );
    expect(thirdZh.status).toBe(429);
    const zhBody = (await thirdZh.json()) as { error: { message: string } };
    expect(zhBody.error.message).toContain("评论过于频繁");

    // A different IP is unaffected
    const otherIp = await postComment(
      { guestName: "Bob", content: "Comment from another IP" },
      { "CF-Connecting-IP": "198.51.100.11" },
    );
    expect(otherIp.status).toBe(201);
    // Unbound env disables cooldown instead of relying on isolate-local memory
    const unbound = await setupCooldownApp();
    const u1 = await unbound.postComment(
      { guestName: "Alice", content: "First unbound" },
      { "CF-Connecting-IP": "198.51.100.12" },
    );
    const u2 = await unbound.postComment(
      { guestName: "Alice", content: "Second unbound" },
      { "CF-Connecting-IP": "198.51.100.12" },
    );
    expect(u1.status).toBe(201);
    expect(u2.status).toBe(201);
  });

  test("admin bypasses comment cooldown", async () => {
    const { postComment, adminToken } = await setupCooldownApp({ cooldownSeconds: 60 });
    const headers = {
      Authorization: `Bearer ${adminToken}`,
      "CF-Connecting-IP": "198.51.100.20",
    };

    const first = await postComment({ content: "Admin comment 1" }, headers);
    expect(first.status).toBe(201);

    const second = await postComment({ content: "Admin comment 2" }, headers);
    expect(second.status).toBe(201);
  });

  test("cooldownSeconds = 0 disables cooldown for guests", async () => {
    const { postComment } = await setupCooldownApp({ cooldownSeconds: 0 });
    const headers = { "CF-Connecting-IP": "198.51.100.30" };

    const first = await postComment({ guestName: "Guest", content: "First" }, headers);
    expect(first.status).toBe(201);

    const second = await postComment({ guestName: "Guest", content: "Second" }, headers);
    expect(second.status).toBe(201);
  });

  test("cooldown check invokes c.env.RATE_LIMITER and enforces cooldown across isolate resets", async () => {
    const calls: string[] = [];
    const seenCooldownKeys = new Set<string>();
    const rateLimiter = {
      limit: async ({ key }: { key: string }) => {
        calls.push(key);
        if (key.startsWith("comments:cooldown:")) {
          if (seenCooldownKeys.has(key)) {
            return { success: false };
          }
          seenCooldownKeys.add(key);
        }
        return { success: true };
      },
    } as unknown as NonNullable<RinEnv["RATE_LIMITER"]>;

    const { postComment } = await setupCooldownApp(
      { cooldownSeconds: 20 },
      { RATE_LIMITER: rateLimiter },
    );

    const first = await postComment(
      { guestName: "Alice", content: "First comment" },
      { "CF-Connecting-IP": "198.51.100.50", "Accept-Language": "en" },
    );
    expect(first.status).toBe(201);
    expect(calls).toContain("comments:cooldown:20:ip:198.51.100.50");

    const second = await postComment(
      { guestName: "Alice", content: "Second comment on another isolate" },
      { "CF-Connecting-IP": "198.51.100.50", "Accept-Language": "en" },
    );
    expect(second.status).toBe(429);
    expect(second.headers.get("Retry-After")).toBe("20");
    const body = (await second.json()) as { error: { code: string; messageKey: string } };
    expect(body.error.code).toBe("RATE_LIMITED");
    expect(body.error.messageKey).toBe("comments.cooldownActive");
    expect(calls.filter((k) => k === "comments:cooldown:20:ip:198.51.100.50")).toHaveLength(2);
  });
});
