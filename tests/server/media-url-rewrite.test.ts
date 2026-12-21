import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { MediaRewriteUrlsPayload } from "@openrin/blog-core/events";
import { createApiApp } from "@openrin/server";
import { hashPassword } from "@openrin/server/crypto";
import { registerCommentsMediaRewriteHooks } from "../../plugins/comments/src/server/media-hooks.ts";
import { registerEntriesMediaRewriteHooks } from "../../plugins/entries/src/server/media-hooks.ts";
import { registerFriendsMediaRewriteHooks } from "../../plugins/friends/src/server/media-hooks.ts";
import type { MediaEventEmitter } from "../../plugins/media/src/lib/media-hooks.ts";
import {
  extractLegacyHostFromAssetUrl,
  MEDIA_URL_REWRITE_TASK,
  readMediaUrlRewriteJob,
  rewriteJsonValueMediaUrls,
  rewriteMediaUrlsInText,
  rewriteSingleMediaUrl,
  runMediaUrlRewriteChunk,
  startMediaUrlRewriteJob,
} from "../../plugins/media/src/lib/media-url-rewrite.ts";
import { registerMomentsMediaRewriteHooks } from "../../plugins/moments/src/server/media-hooks.ts";
import { createSqliteD1Mock } from "./d1-mock.ts";
import { TEST_BUILTIN_PLUGINS } from "./test-plugins.ts";

function createMockTaskQueue() {
  const sent: unknown[] = [];
  return {
    sent,
    binding: {
      async send(msg: unknown) {
        sent.push(msg);
      },
      async sendBatch(messages: Array<{ body: unknown }>) {
        for (const m of messages) sent.push(m.body);
      },
    } as unknown as Queue<unknown>,
  };
}

function setupDb() {
  const sqlite = new Database(":memory:");
  for (const file of [
    "../../migrations/0000_init.sql",
    "../../migrations/0001_moment_translations.sql",
    "../../migrations/0002_entry_translation_order.sql",
    "../../migrations/0005_media_variants.sql",
  ]) {
    sqlite.exec(readFileSync(resolve(import.meta.dir, file), "utf8"));
  }
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS comments (
      id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
      entry_id INTEGER NOT NULL,
      user_id INTEGER,
      parent_id INTEGER,
      guest_name TEXT DEFAULT '' NOT NULL,
      guest_email TEXT DEFAULT '' NOT NULL,
      guest_website TEXT DEFAULT '' NOT NULL,
      content TEXT NOT NULL,
      status TEXT DEFAULT 'pending' NOT NULL,
      created_at TEXT DEFAULT '' NOT NULL,
      updated_at TEXT DEFAULT '' NOT NULL
    );
    CREATE TABLE IF NOT EXISTS moments (
      id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
      author_id INTEGER NOT NULL,
      content_md TEXT NOT NULL,
      rendered_html TEXT NOT NULL,
      media_json TEXT DEFAULT '[]' NOT NULL,
      translations_json TEXT DEFAULT '{}' NOT NULL,
      created_at TEXT DEFAULT '' NOT NULL,
      updated_at TEXT DEFAULT '' NOT NULL
    );
    CREATE TABLE IF NOT EXISTS friends (
      id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
      name TEXT NOT NULL,
      description TEXT DEFAULT '' NOT NULL,
      avatar_url TEXT NOT NULL,
      site_url TEXT NOT NULL,
      rss_url TEXT,
      user_id INTEGER,
      status TEXT DEFAULT 'pending' NOT NULL,
      health_status TEXT DEFAULT 'unknown' NOT NULL,
      last_checked_at TEXT,
      sort_order INTEGER DEFAULT 0 NOT NULL,
      created_at TEXT DEFAULT '' NOT NULL,
      updated_at TEXT DEFAULT '' NOT NULL
    );
  `);
  return { sqlite, d1: createSqliteD1Mock(sqlite) };
}

describe("media-url-rewrite pure helpers", () => {
  test("rewrites /blob/ and legacy hosts to new CDN host and preserves unrelated URLs", () => {
    const opts = {
      targetHost: "https://media.example.com",
      oldHosts: ["https://old-cdn.example.com"],
      siteOrigin: "https://blog.example.com",
    };

    expect(rewriteSingleMediaUrl("/blob/uploads/2026/a.webp", opts)).toBe(
      "https://media.example.com/uploads/2026/a.webp",
    );
    expect(rewriteSingleMediaUrl("https://blog.example.com/blob/uploads/b.png", opts)).toBe(
      "https://media.example.com/uploads/b.png",
    );
    expect(rewriteSingleMediaUrl("https://old-cdn.example.com/uploads/c.png", opts)).toBe(
      "https://media.example.com/uploads/c.png",
    );
    expect(rewriteSingleMediaUrl("/blob/pending", opts)).toBe("/blob/pending");
    expect(rewriteSingleMediaUrl("https://other.example.com/pic.png", opts)).toBe(
      "https://other.example.com/pic.png",
    );
    expect(rewriteSingleMediaUrl("https://media.example.com/uploads/2026/a.webp", opts)).toBe(
      "https://media.example.com/uploads/2026/a.webp",
    );
  });

  test("rewrites back to /blob/ when targetHost is cleared", () => {
    const opts = { targetHost: "", oldHosts: ["https://media.example.com"] };
    expect(rewriteSingleMediaUrl("https://media.example.com/uploads/a.webp", opts)).toBe(
      "/blob/uploads/a.webp",
    );
  });

  test("rewrites Markdown, HTML, srcset, and JSON leaves without touching /blob/* globs", () => {
    const opts = {
      targetHost: "https://media.example.com",
      oldHosts: ["https://old.example.com"],
      siteOrigin: "https://blog.example.com",
    };
    const text = [
      "![hero](/blob/uploads/hero.webp?w=768)",
      '<img src="/blob/uploads/pic.png" srcset="/blob/_variants/pic-sm.webp 320w, https://old.example.com/_variants/pic-md.webp 768w" />',
      "Keep `/blob/*` and https://external.example.org/img.png untouched.",
    ].join("\n");

    const updated = rewriteMediaUrlsInText(text, opts);
    expect(updated).toContain("![hero](https://media.example.com/uploads/hero.webp?w=768)");
    expect(updated).toContain('src="https://media.example.com/uploads/pic.png"');
    expect(updated).toContain(
      'srcset="https://media.example.com/_variants/pic-sm.webp 320w, https://media.example.com/_variants/pic-md.webp 768w"',
    );
    expect(updated).toContain("`/blob/*`");
    expect(updated).toContain("https://external.example.org/img.png");
    expect(rewriteMediaUrlsInText(updated, opts)).toBe(updated);

    const jsonOut = rewriteJsonValueMediaUrls(
      {
        footerMd: "![logo](/blob/uploads/logo.png)",
        footerHtml: '<img src="/blob/uploads/logo.png" />',
      },
      opts,
      "text",
    );
    expect(jsonOut).toEqual({
      footerMd: "![logo](https://media.example.com/uploads/logo.png)",
      footerHtml: '<img src="https://media.example.com/uploads/logo.png" />',
    });

    expect(
      extractLegacyHostFromAssetUrl(
        "https://old.example.com/uploads/2026/a.png",
        "uploads/2026/a.png",
        "https://media.example.com",
      ),
    ).toBe("https://old.example.com");
  });
});

describe("media-url-rewrite chunked queue job", () => {
  test("rewrites all tables, auto-discovers old host from media_assets, and bumps cacheEpoch", async () => {
    const { sqlite, d1 } = setupDb();
    const queue = createMockTaskQueue();
    const now = "2026-12-17T10:00:00.000Z";
    const env = { DB: d1, TASK_QUEUE: queue.binding, SITE_ORIGIN: "https://blog.example.com" };

    sqlite
      .prepare(
        "INSERT INTO users (id, username, email, password_hash, role, display_name, avatar_url, created_at, updated_at) VALUES (1, 'admin', 'a@b.c', 'hash', 'admin', 'Admin', 'https://legacy.example.com/uploads/avatar.webp', ?, ?)",
      )
      .run(now, now);
    sqlite
      .prepare(
        "INSERT INTO media_assets (id, key, url, mime_type, size_bytes, storage_backend, uploader_id, created_at) VALUES (1, 'uploads/cover.webp', '/blob/uploads/cover.webp', 'image/webp', 100, 'r2', 1, ?), (2, 'uploads/avatar.webp', 'https://legacy.example.com/uploads/avatar.webp', 'image/webp', 100, 'r2', 1, ?)",
      )
      .run(now, now);
    sqlite
      .prepare(
        "INSERT INTO media_variants (id, asset_id, preset, width, height, key, url, mime_type, size_bytes, created_at) VALUES (1, 1, 'sm', 320, 180, '_variants/cover-sm.webp', '/blob/_variants/cover-sm.webp', 'image/webp', 40, ?)",
      )
      .run(now);
    sqlite
      .prepare(
        "INSERT INTO entries (id, slug, type, status, listed, cover_image, author_id, created_at, updated_at) VALUES (1, 'hello', 'post', 'published', 1, '/blob/uploads/cover.webp', 1, ?, ?)",
      )
      .run(now, now);
    sqlite
      .prepare(
        "INSERT INTO entry_translations (id, entry_id, locale, title, summary, ai_summary, content_md, rendered_html, plain_text, toc_json, sort_order, updated_at) VALUES (1, 1, 'zh-CN', 'Hello', '', '', '![c](/blob/uploads/cover.webp) and ![](https://legacy.example.com/uploads/avatar.webp)', '<p><img src=\"/blob/uploads/cover.webp\" /></p>', 'Hello', '[]', 0, ?)",
      )
      .run(now);
    sqlite
      .prepare(
        'INSERT INTO moments (id, author_id, content_md, rendered_html, media_json, translations_json, created_at, updated_at) VALUES (1, 1, \'![](https://blog.example.com/blob/uploads/m.webp)\', \'<p><img src="/blob/uploads/m.webp" /></p>\', \'["/blob/uploads/m.webp"]\', \'{"en":{"contentMd":"![](/blob/uploads/m.webp)"}}\', ?, ?)',
      )
      .run(now, now);
    sqlite
      .prepare(
        "INSERT INTO friends (id, name, description, avatar_url, site_url, status, sort_order, created_at, updated_at) VALUES (1, 'Bob', '', '/blob/friends/bob.webp', 'https://bob.example', 'approved', 0, ?, ?)",
      )
      .run(now, now);
    sqlite
      .prepare(
        "INSERT INTO comments (id, entry_id, content, status, created_at, updated_at) VALUES (1, 1, '![pic](/blob/uploads/c.png)', 'approved', ?, ?)",
      )
      .run(now, now);
    sqlite
      .prepare(
        "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES ('site.avatar', ?, 1, ?), ('site.favicon', ?, 1, ?), ('site.footer', ?, 1, ?), ('cache.epoch', '1', 1, ?)",
      )
      .run(
        JSON.stringify("/blob/uploads/site-avatar.webp"),
        now,
        JSON.stringify("/blob/uploads/fav.webp"),
        now,
        JSON.stringify({
          footerMd: "![f](/blob/uploads/f.png)",
          footerHtml: '<img src="/blob/uploads/f.png" />',
        }),
        now,
        now,
      );

    const testEmitter = {
      async serial(name: string, payload: unknown) {
        if (name === "media:rewrite-urls") {
          const rewritePayload = payload as MediaRewriteUrlsPayload;
          registerFriendsMediaRewriteHooks(rewritePayload);
          registerMomentsMediaRewriteHooks(rewritePayload);
          registerCommentsMediaRewriteHooks(rewritePayload);
          registerEntriesMediaRewriteHooks(rewritePayload);
        }
      },
    } as MediaEventEmitter;

    await startMediaUrlRewriteJob(d1, env as never, {
      targetHost: "https://media.example.com",
      siteOrigin: "https://blog.example.com",
    });

    while (queue.sent.length > 0) {
      const msg = queue.sent.shift() as { type: string; data: Record<string, unknown> };
      expect(msg.type).toBe(MEDIA_URL_REWRITE_TASK);
      await runMediaUrlRewriteChunk(d1, env as never, msg.data, { emit: testEmitter });
    }

    const job = await readMediaUrlRewriteJob(d1);
    expect(job.status).toBe("completed");
    expect(job.updatedCount).toBeGreaterThanOrEqual(11);

    expect(
      (sqlite.prepare("SELECT url FROM media_assets WHERE id = 1").get() as { url: string }).url,
    ).toBe("https://media.example.com/uploads/cover.webp");
    expect(
      (sqlite.prepare("SELECT url FROM media_assets WHERE id = 2").get() as { url: string }).url,
    ).toBe("https://media.example.com/uploads/avatar.webp");
    expect(
      (sqlite.prepare("SELECT url FROM media_variants WHERE id = 1").get() as { url: string }).url,
    ).toBe("https://media.example.com/_variants/cover-sm.webp");
    expect(
      (
        sqlite.prepare("SELECT cover_image FROM entries WHERE id = 1").get() as {
          cover_image: string;
        }
      ).cover_image,
    ).toBe("https://media.example.com/uploads/cover.webp");
    const tr = sqlite
      .prepare("SELECT content_md, rendered_html FROM entry_translations WHERE id = 1")
      .get() as { content_md: string; rendered_html: string };
    expect(tr.content_md).toBe(
      "![c](https://media.example.com/uploads/cover.webp) and ![](https://media.example.com/uploads/avatar.webp)",
    );
    expect(tr.rendered_html).toBe(
      '<p><img src="https://media.example.com/uploads/cover.webp" /></p>',
    );
    const moment = sqlite
      .prepare("SELECT media_json, translations_json FROM moments WHERE id = 1")
      .get() as { media_json: string; translations_json: string };
    expect(moment.media_json).toBe('["https://media.example.com/uploads/m.webp"]');
    expect(moment.translations_json).toContain("https://media.example.com/uploads/m.webp");
    expect(
      (sqlite.prepare("SELECT avatar_url FROM users WHERE id = 1").get() as { avatar_url: string })
        .avatar_url,
    ).toBe("https://media.example.com/uploads/avatar.webp");
    expect(
      (
        sqlite.prepare("SELECT avatar_url FROM friends WHERE id = 1").get() as {
          avatar_url: string;
        }
      ).avatar_url,
    ).toBe("https://media.example.com/friends/bob.webp");
    expect(
      (sqlite.prepare("SELECT content FROM comments WHERE id = 1").get() as { content: string })
        .content,
    ).toBe("![pic](https://media.example.com/uploads/c.png)");
    expect(
      (
        sqlite.prepare("SELECT value_json FROM site_settings WHERE key = 'cache.epoch'").get() as {
          value_json: string;
        }
      ).value_json,
    ).toBe("2");
  });

  test("PATCH /api/v1/admin/settings changing s3AccessHost auto-enqueues rewrite and media routes work", async () => {
    const { sqlite, d1 } = setupDb();
    const queue = createMockTaskQueue();
    const now = "2026-12-17T10:00:00.000Z";
    const passHash = await hashPassword("admin-secret");
    sqlite
      .prepare(
        "INSERT INTO users (id, username, email, password_hash, role, display_name, created_at, updated_at) VALUES (1, 'admin', 'admin@example.com', ?, 'admin', 'Admin', ?, ?)",
      )
      .run(passHash, now, now);

    const app = createApiApp({ plugins: TEST_BUILTIN_PLUGINS });
    const env = { DB: d1, JWT_SECRET: "test-secret", TASK_QUEUE: queue.binding };

    const loginRes = await app.fetch(
      new Request("http://localhost/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "admin", password: "admin-secret", mode: "cookie" }),
      }),
      env as never,
    );
    expect(loginRes.status).toBe(200);
    const cookie = loginRes.headers.get("set-cookie")!.split(";")[0]!;

    const patchRes = await app.fetch(
      new Request("http://localhost/v1/admin/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({
          sections: {
            storage: {
              s3AccessHost: "https://media.example.com",
            },
          },
        }),
      }),
      env as never,
    );
    expect(patchRes.status).toBe(200);
    const patchJson = (await patchRes.json()) as { ok: boolean; mediaUrlRewriteQueued?: boolean };
    expect(patchJson.ok).toBe(true);
    expect(patchJson.mediaUrlRewriteQueued).toBe(true);
    expect(queue.sent.some((m) => (m as { type?: string }).type === MEDIA_URL_REWRITE_TASK)).toBe(
      true,
    );

    const statusRes = await app.fetch(
      new Request("http://localhost/v1/admin/media/rewrite-urls", {
        headers: { Cookie: cookie },
      }),
      env as never,
    );
    expect(statusRes.status).toBe(200);
    const statusJson = (await statusRes.json()) as { job: { status: string; targetHost: string } };
    expect(statusJson.job.status).toBe("running");
    expect(statusJson.job.targetHost).toBe("https://media.example.com");

    const conflictRes = await app.fetch(
      new Request("http://localhost/v1/admin/media/rewrite-urls", {
        method: "POST",
        headers: { Cookie: cookie },
      }),
      env as never,
    );
    expect(conflictRes.status).toBe(409);
  });
});
