import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BLOG_SETTING_KEYS } from "@openrin/blog-core/contracts";
import { Router } from "@openrin/contracts/router";
import type { ServerEnv } from "@openrin/server";
import { enqueueApprovedCommentNotifications } from "../server/comment-notifications.ts";
import {
  buildGravatarUrl,
  DEFAULT_GRAVATAR_BASE_URL,
  md5Hex,
  normalizeGravatarBaseUrl,
  resolveCommentAvatar,
} from "../server/gravatar.ts";
import { mapPublicCommentRow, type PublicCommentRow } from "../server/mappers.ts";
import { COMMENT_NOTIFICATION_EVENTS } from "../server/notification-events.ts";
import { extractCommentVars, SAMPLE_COMMENT_AVATAR_URL } from "../server/notification-vars.ts";
import { createPublicCommentsRoutes } from "../server/routes-public.ts";
import { DEFAULT_COMMENTS_CONFIG, normalizeCommentsConfig } from "../server/settings.ts";

function createTestD1() {
  const sqlite = new Database(":memory:");
  const initSql = readFileSync(
    join(import.meta.dir, "../../../../migrations/0000_init.sql"),
    "utf8",
  );
  sqlite.exec(initSql);
  sqlite.exec(
    readFileSync(
      join(import.meta.dir, "../../../../migrations/0002_entry_translation_order.sql"),
      "utf8",
    ),
  );

  const makeStmt = (sql: string, args: unknown[] = []) => {
    const stmt = {
      sql,
      args,
      bind: (...next: unknown[]) => makeStmt(sql, next),
      all: async () => ({ results: sqlite.query(sql).all(...(args as never[])) }),
      first: async () => sqlite.query(sql).get(...(args as never[])) ?? null,
      run: async () => {
        sqlite.query(sql).run(...(args as never[]));
        return { success: true };
      },
    };
    return stmt;
  };

  return {
    sqlite,
    db: {
      prepare: (sql: string) => makeStmt(sql),
      batch: async (stmts: Array<{ all: () => Promise<unknown> }>) => {
        const out = [];
        for (const s of stmts) out.push(await s.all());
        return out;
      },
    } as unknown as D1Database,
  };
}

describe("gravatar helpers", () => {
  test("computes RFC 1321 MD5 test vectors", () => {
    expect(md5Hex("")).toBe("d41d8cd98f00b204e9800998ecf8427e");
    expect(md5Hex("abc")).toBe("900150983cd24fb0d6963f7d28e17f72");
    expect(md5Hex("message digest")).toBe("f96b697d7cb7938d525a2f31aaf161d0");
    expect(md5Hex("  MyEmailAddress@example.com ".trim().toLowerCase())).toBe(
      "0bc83cb571cd1c50ba6f3e8a78ef1346",
    );
  });

  test("normalizes custom HTTPS mirror URLs and rejects unsafe inputs", () => {
    expect(normalizeGravatarBaseUrl("")).toBe(DEFAULT_GRAVATAR_BASE_URL);
    expect(normalizeGravatarBaseUrl("http://insecure.example/avatar/")).toBe(
      DEFAULT_GRAVATAR_BASE_URL,
    );
    expect(normalizeGravatarBaseUrl("javascript:alert(1)")).toBe(DEFAULT_GRAVATAR_BASE_URL);
    expect(normalizeGravatarBaseUrl("https://user:pass@mirror.example/avatar/")).toBe(
      DEFAULT_GRAVATAR_BASE_URL,
    );
    expect(normalizeGravatarBaseUrl("https://cravatar.cn/avatar")).toBe(
      "https://cravatar.cn/avatar/",
    );
    expect(normalizeGravatarBaseUrl("https://weavatar.com/avatar/?foo=bar#hash")).toBe(
      "https://weavatar.com/avatar/",
    );
  });

  test("builds normalized Gravatar URL and respects user avatar & enabled toggle", () => {
    expect(buildGravatarUrl("  ")).toBeNull();
    expect(buildGravatarUrl("User@Example.com", "https://cravatar.cn/avatar", 96)).toBe(
      `https://cravatar.cn/avatar/${md5Hex("user@example.com")}?s=96&d=mp`,
    );
    expect(
      resolveCommentAvatar("https://cdn.example/u.png", "guest@example.com", {
        gravatarEnabled: true,
        gravatarBaseUrl: "https://cravatar.cn/avatar/",
      }),
    ).toBe("https://cdn.example/u.png");
    expect(
      resolveCommentAvatar(null, "guest@example.com", {
        gravatarEnabled: false,
        gravatarBaseUrl: "https://cravatar.cn/avatar/",
      }),
    ).toBeNull();
    expect(
      resolveCommentAvatar(null, "", {
        gravatarEnabled: true,
        gravatarBaseUrl: "https://cravatar.cn/avatar/",
      }),
    ).toBeNull();
  });

  test("normalizes comments settings defaults", () => {
    expect(normalizeCommentsConfig(undefined)).toEqual(DEFAULT_COMMENTS_CONFIG);
    expect(
      normalizeCommentsConfig({
        gravatarEnabled: false,
        gravatarBaseUrl: "https://cravatar.cn/avatar",
      }),
    ).toMatchObject({
      gravatarEnabled: false,
      gravatarBaseUrl: "https://cravatar.cn/avatar/",
    });
  });

  test("public mapper and GET endpoint return hashed Gravatar without leaking guest_email", async () => {
    const rawEmail = "Visitor@OpenRin.org";
    const expectedHash = md5Hex(rawEmail.trim().toLowerCase());
    const row: PublicCommentRow = {
      id: 1,
      entry_id: 1,
      parent_id: null,
      user_id: null,
      guest_name: "Alice",
      guest_email: rawEmail,
      guest_website: "https://alice.example",
      content: "Hello",
      status: "approved",
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: "2026-01-01T00:00:00.000Z",
      user_display_name: null,
      user_avatar: null,
    };
    const dto = mapPublicCommentRow(row, {
      ...DEFAULT_COMMENTS_CONFIG,
      gravatarBaseUrl: "https://cravatar.cn/avatar/",
    });
    expect(dto.authorAvatar).toBe(`https://cravatar.cn/avatar/${expectedHash}?s=80&d=mp`);
    expect(JSON.stringify(dto)).not.toContain(rawEmail);
    expect(JSON.stringify(dto)).not.toContain("guest_email");

    const { sqlite, db } = createTestD1();
    sqlite
      .query(
        "INSERT INTO users (id, username, email, password_hash, display_name, role, created_at, updated_at) VALUES (1, 'admin', 'admin@example.com', 'x', 'Admin', 'admin', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
      )
      .run();
    sqlite
      .query(
        "INSERT INTO entries (id, slug, type, status, listed, author_id, published_at, created_at, updated_at) VALUES (1, 'hello', 'post', 'published', 1, 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
      )
      .run();
    sqlite
      .query(
        "INSERT INTO comments (id, entry_id, guest_name, guest_email, guest_website, content, status, created_at, updated_at) VALUES (1, 1, 'Alice', ?, '', 'Nice post', 'approved', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
      )
      .run(rawEmail);
    sqlite
      .query(
        "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 0, '2026-01-01T00:00:00.000Z')",
      )
      .run(
        BLOG_SETTING_KEYS.COMMENTS_CONFIG,
        JSON.stringify({ gravatarEnabled: true, gravatarBaseUrl: "https://cravatar.cn/avatar/" }),
      );

    const root = new Router<ServerEnv>();
    root.use("*", async (c, next) => {
      c.set("rawDb", db);
      c.set("db", db);
      await next();
    });
    root.route("/", createPublicCommentsRoutes());
    const res = await root.fetch(new Request("http://localhost/?entryId=1"), {} as never);
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain(`https://cravatar.cn/avatar/${expectedHash}?s=80&d=mp`);
    expect(body).not.toContain(rawEmail);
    expect(body).not.toContain("visitor@openrin.org");
  });

  test("extractCommentVars exposes avatarUrl and all 5 comment events declare it", () => {
    const avatarUrl = `https://cravatar.cn/avatar/${md5Hex("reader@example.com")}?s=80&d=mp`;
    const vars = extractCommentVars(
      {
        entrySlug: "hello-rin",
        entryTitle: "Hello Rin",
        entryType: "post",
        comment: {
          id: 7,
          authorName: "Reader",
          authorAvatar: `  ${avatarUrl}  `,
          content: "Nice!",
          status: "approved",
        },
      },
      { siteName: "Rin", siteOrigin: "https://rin.example.com", locale: "en" },
      { pending: false },
    );
    expect(vars.avatarUrl).toBe(avatarUrl);

    const missing = extractCommentVars(
      {
        entrySlug: "hello-rin",
        entryTitle: "Hello Rin",
        entryType: "post",
        comment: { id: 8, authorName: "Anon", authorAvatar: null, content: "Hi" },
      },
      { siteName: "Rin", siteOrigin: "https://rin.example.com", locale: "en" },
      { pending: false },
    );
    expect(missing.avatarUrl).toBe("");

    expect(COMMENT_NOTIFICATION_EVENTS.map((e) => e.id).sort()).toEqual([
      "comment.approvedNotice",
      "comment.created",
      "comment.pending",
      "comment.replied",
      "comment.replyNotice",
    ]);
    for (const ev of COMMENT_NOTIFICATION_EVENTS) {
      expect(ev.variables).toContain("avatarUrl");
      const sampleVars = ev.extractVars?.(ev.samplePayload ?? {}, {
        siteName: "Rin",
        siteOrigin: "https://rin.example.com",
        locale: "en",
      });
      expect(sampleVars?.avatarUrl).toBe(SAMPLE_COMMENT_AVATAR_URL);
    }
  });

  test("enqueueApprovedCommentNotifications resolves Gravatar CDN URL for guest comments", async () => {
    const { sqlite, db } = createTestD1();
    const guestEmail = "Guest@OpenRin.org";
    const expectedAvatar = `https://cravatar.cn/avatar/${md5Hex(guestEmail.toLowerCase())}?s=80&d=mp`;
    const now = "2026-01-01T00:00:00.000Z";

    sqlite
      .query(
        "INSERT INTO users (id, username, email, password_hash, display_name, avatar_url, role, created_at, updated_at) VALUES (1, 'admin', 'admin@example.com', 'x', 'Admin', 'https://cdn.example/admin.png', 'admin', ?, ?)",
      )
      .run(now, now);
    sqlite
      .query(
        "INSERT INTO entries (id, slug, type, status, listed, author_id, published_at, created_at, updated_at) VALUES (1, 'hello', 'post', 'published', 1, 1, ?, ?, ?)",
      )
      .run(now, now, now);
    sqlite
      .query(
        "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, sort_order, updated_at) VALUES (1, 'en', 'Hello', '', '', '', 0, ?)",
      )
      .run(now);
    sqlite
      .query(
        "INSERT INTO comments (id, entry_id, guest_name, guest_email, guest_website, content, status, created_at, updated_at) VALUES (1, 1, 'Guest', ?, '', 'Approved!', 'approved', ?, ?)",
      )
      .run(guestEmail, now, now);
    sqlite
      .query(
        "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 0, ?)",
      )
      .run(
        BLOG_SETTING_KEYS.COMMENTS_CONFIG,
        JSON.stringify({
          gravatarEnabled: true,
          gravatarBaseUrl: "https://cravatar.cn/avatar/",
          notifyOnApproval: true,
        }),
        now,
      );

    const queued: Array<{
      body: { data?: { event?: string; payload?: { comment?: { authorAvatar?: string | null } } } };
    }> = [];
    const env = {
      DB: db,
      TASK_QUEUE: {
        send: async (body: unknown) => {
          queued.push({ body: body as (typeof queued)[number]["body"] });
        },
        sendBatch: async (items: Array<{ body: unknown }>) => {
          for (const item of items) {
            queued.push({ body: item.body as (typeof queued)[number]["body"] });
          }
        },
      },
    } as never;

    await enqueueApprovedCommentNotifications(db, env, [1], "https://rin.example.com");
    expect(queued).toHaveLength(1);
    expect(queued[0]!.body.data?.event).toBe("comment.approvedNotice");
    expect(queued[0]!.body.data?.payload?.comment?.authorAvatar).toBe(expectedAvatar);
  });
});
