import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { RinEnv } from "@openrin/server";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import { createMockTaskQueue } from "../../../../tests/server/test-plugins.ts";
import { importRinArchive } from "../lib/importer-archive.ts";
import { buildNativeZip } from "../lib/zip-native.ts";

function setupTestDb() {
  const sqlite = new Database(":memory:");
  for (const file of [
    "0000_init.sql",
    "0001_moment_translations.sql",
    "0002_entry_translation_order.sql",
    "0003_analytics_timeseries.sql",
    "0004_default_show_untranslated.sql",
    "0005_media_variants.sql",
  ]) {
    sqlite.exec(readFileSync(resolve(import.meta.dir, `../../../../migrations/${file}`), "utf8"));
  }
  const now = new Date().toISOString();
  sqlite
    .prepare(
      "INSERT INTO users (id, username, display_name, password_hash, role, status, created_at, updated_at) VALUES (1, 'admin', 'Admin', 'hash', 'admin', 'active', ?, ?)",
    )
    .run(now, now);
  sqlite
    .prepare(
      "INSERT INTO entries (id, slug, type, status, listed, author_id, created_at, updated_at) VALUES (1, 'hello-world', 'post', 'published', 1, 1, ?, ?)",
    )
    .run(now, now);
  const d1 = createSqliteD1Mock(sqlite);
  return { sqlite, d1 };
}

function createMockR2Env(d1: D1Database) {
  const r2Store = new Map<string, { body: Uint8Array; contentType: string }>();
  return {
    DB: d1,
    TASK_QUEUE: createMockTaskQueue().binding,
    MEDIA_BUCKET: {
      get: async () => null,
      put: async (
        key: string,
        value: Uint8Array,
        opts?: { httpMetadata?: { contentType?: string } },
      ) => {
        r2Store.set(key, {
          body: value,
          contentType: opts?.httpMetadata?.contentType ?? "application/octet-stream",
        });
        return null;
      },
      head: async () => null,
      delete: async () => {},
    } as unknown as R2Bucket,
  } as unknown as RinEnv;
}

describe("archive social URL sanitization", () => {
  test("strips unsafe guestWebsite schemes in imported comments while preserving http/https", async () => {
    const { sqlite, d1 } = setupTestDb();
    const env = createMockR2Env(d1);

    const comments = [
      {
        id: 1,
        feedId: 1,
        entrySlug: "hello-world",
        guestName: "XssJs",
        guestWebsite: "javascript:alert(1)",
        content: "Comment 1",
      },
      {
        id: 2,
        feedId: 1,
        entrySlug: "hello-world",
        guestName: "XssData",
        guestWebsite: "data:text/html,<script>alert(1)</script>",
        content: "Comment 2",
      },
      {
        id: 3,
        feedId: 1,
        entrySlug: "hello-world",
        guestName: "XssVbs",
        guestWebsite: "vbscript:msgbox(1)",
        content: "Comment 3",
      },
      {
        id: 4,
        feedId: 1,
        entrySlug: "hello-world",
        guestName: "ValidHttps",
        guestWebsite: "https://alice.example/blog",
        content: "Comment 4",
      },
      {
        id: 5,
        feedId: 1,
        entrySlug: "hello-world",
        guestName: "ValidHttp",
        guestWebsite: "http://bob.example",
        content: "Comment 5",
      },
      {
        id: 6,
        feedId: 1,
        entrySlug: "hello-world",
        guestName: "XssTab",
        guestWebsite: "java\tscript:alert(1)",
        content: "Comment 6",
      },
      {
        id: 7,
        feedId: 1,
        entrySlug: "hello-world",
        guestName: "ValidUpper",
        guestWebsite: "  HTTPS://CHARLIE.EXAMPLE/me  ",
        content: "Comment 7",
      },
    ];

    const zipBytes = await buildNativeZip([
      {
        name: "manifest.json",
        bytes: Buffer.from(
          JSON.stringify({
            version: "rin-export-v2",
            source: "next",
            exportedAt: new Date().toISOString(),
          }),
          "utf8",
        ),
        compress: true,
      },
      {
        name: "posts/hello-world/index.md",
        bytes: Buffer.from("---\nid: 1\nslug: hello-world\ntitle: Hello\n---\n\nBody\n", "utf8"),
        compress: true,
      },
      {
        name: "comments.json",
        bytes: Buffer.from(JSON.stringify(comments), "utf8"),
        compress: true,
      },
    ]);

    const stats = await importRinArchive({
      db: d1,
      d1,
      env,
      userId: 1,
      file: new File([zipBytes as unknown as BlobPart], "comments-xss.zip", {
        type: "application/zip",
      }),
      includeEntries: false,
      includeMoments: false,
      includeFriends: false,
      includeComments: true,
    });

    expect(stats.importedComments).toBe(7);
    expect(stats.skipped).toBe(0);

    const rows = sqlite
      .prepare("SELECT guest_name, guest_website FROM comments ORDER BY id ASC")
      .all() as Array<{ guest_name: string; guest_website: string }>;

    expect(rows).toEqual([
      { guest_name: "XssJs", guest_website: "" },
      { guest_name: "XssData", guest_website: "" },
      { guest_name: "XssVbs", guest_website: "" },
      { guest_name: "ValidHttps", guest_website: "https://alice.example/blog" },
      { guest_name: "ValidHttp", guest_website: "http://bob.example/" },
      { guest_name: "XssTab", guest_website: "" },
      { guest_name: "ValidUpper", guest_website: "https://charlie.example/me" },
    ]);
  });

  test("rejects unsafe siteUrl/avatarUrl and strips unsafe rssUrl in imported friends", async () => {
    const { sqlite, d1 } = setupTestDb();
    const env = createMockR2Env(d1);
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

    const friends = [
      {
        name: "Evil Site JS",
        url: "javascript:alert(1)",
        avatar: "https://safe.example/avatar.png",
      },
      {
        name: "Evil Site Data",
        url: "data:text/html,<script>alert(1)</script>",
        avatar: "https://safe.example/avatar.png",
      },
      {
        name: "Evil Avatar JS",
        url: "https://evil-avatar-js.example",
        avatar: "javascript:alert(document.domain)",
      },
      {
        name: "Evil Avatar Data SVG",
        url: "https://evil-avatar-data.example",
        avatar: "data:image/svg+xml,<svg onload=alert(1)>",
      },
      {
        name: "Evil Avatar Data PNG",
        url: "https://evil-avatar-png.example",
        avatar: "data:image/png;base64,iVBORw0KGgo=",
      },
      {
        name: "Evil Avatar VBS",
        url: "https://evil-avatar-vbs.example",
        avatar: "vbscript:msgbox(1)",
      },
      {
        name: "Evil Avatar Backslash Blob",
        url: "https://evil-avatar-backslash.example",
        avatar: "/blob/uploads\\evil.png",
      },
      {
        name: "Safe Friend With Evil RSS",
        url: "https://good-site.example",
        avatar: "https://good-site.example/avatar.png",
        rssUrl: "javascript:alert(1)",
      },
      {
        name: "Safe Friend With Data RSS",
        url: "https://good-site-data-rss.example",
        avatar: "/blob/uploads/existing-avatar.webp",
        rssUrl: "data:application/rss+xml,<rss/>",
      },
      {
        name: "Fully Valid Friend",
        url: "https://valid.example/home",
        avatar: "https://valid.example/avatar.png",
        rssUrl: "https://valid.example/feed.xml",
      },
      {
        name: "Bundled Relative Avatar Friend",
        url: "http://bundled.example",
        avatar: "./friends/0001.png",
        rssUrl: null,
      },
    ];

    const zipBytes = await buildNativeZip([
      {
        name: "manifest.json",
        bytes: Buffer.from(
          JSON.stringify({
            version: "rin-export-v2",
            source: "next",
            exportedAt: new Date().toISOString(),
          }),
          "utf8",
        ),
        compress: true,
      },
      {
        name: "friends.json",
        bytes: Buffer.from(JSON.stringify(friends), "utf8"),
        compress: true,
      },
      {
        name: "friends/0001.png",
        bytes: pngBytes,
        compress: false,
      },
    ]);

    const stats = await importRinArchive({
      db: d1,
      d1,
      env,
      userId: 1,
      file: new File([zipBytes as unknown as BlobPart], "friends-xss.zip", {
        type: "application/zip",
      }),
      includeEntries: false,
      includeMoments: false,
      includeFriends: true,
      includeComments: false,
    });

    expect(stats.importedFriends).toBe(4);
    expect(stats.skipped).toBe(7);

    const rows = sqlite
      .prepare("SELECT name, site_url, avatar_url, rss_url FROM friends ORDER BY id ASC")
      .all() as Array<{
      name: string;
      site_url: string;
      avatar_url: string;
      rss_url: string | null;
    }>;

    expect(rows).toHaveLength(4);
    expect(rows[0]).toEqual({
      name: "Safe Friend With Evil RSS",
      site_url: "https://good-site.example/",
      avatar_url: "https://good-site.example/avatar.png",
      rss_url: null,
    });
    expect(rows[1]).toEqual({
      name: "Safe Friend With Data RSS",
      site_url: "https://good-site-data-rss.example/",
      avatar_url: "/blob/uploads/existing-avatar.webp",
      rss_url: null,
    });
    expect(rows[2]).toEqual({
      name: "Fully Valid Friend",
      site_url: "https://valid.example/home",
      avatar_url: "https://valid.example/avatar.png",
      rss_url: "https://valid.example/feed.xml",
    });
    expect(rows[3]?.name).toBe("Bundled Relative Avatar Friend");
    expect(rows[3]?.site_url).toBe("http://bundled.example/");
    expect(rows[3]?.avatar_url).toMatch(/^\/blob\/uploads\//);
    expect(rows[3]?.rss_url).toBeNull();
  });
});
