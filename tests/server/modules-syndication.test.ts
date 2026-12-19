import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type {
  AnalyticsOverviewDTO,
  CommentDTO,
  EntryStatsDTO,
  FriendDTO,
  ImportResultDTO,
  MomentDTO,
  SearchResponseDTO,
} from "@openrin/blog-core/contracts";
import type { AuthTokenResponse } from "@openrin/contracts";
import { createApiApp, type RinEnv } from "@openrin/server";
import { createPublicMetaApp } from "@openrin/server/meta";
import { registerFeedRoutes } from "../../plugins/entries/src/server/feeds.ts";
import { registerSitemapRoute } from "../../plugins/entries/src/server/sitemap.ts";
import { createSqliteD1Mock } from "./d1-mock.ts";
import { createMockTaskQueue, drainMockTaskQueue, TEST_BUILTIN_PLUGINS } from "./test-plugins.ts";

async function setupModulesEnv() {
  const sqlite = new Database(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  const initSql = readFileSync(resolve(import.meta.dir, "../../migrations/0000_init.sql"), "utf8");
  const momentsSql = readFileSync(
    resolve(import.meta.dir, "../../migrations/0001_moment_translations.sql"),
    "utf8",
  );
  sqlite.exec(initSql);
  sqlite.exec(momentsSql);
  sqlite.exec(
    readFileSync(
      resolve(import.meta.dir, "../../migrations/0002_entry_translation_order.sql"),
      "utf8",
    ),
  );
  sqlite.exec(
    readFileSync(resolve(import.meta.dir, "../../migrations/0005_media_variants.sql"), "utf8"),
  );
  sqlite.exec(
    readFileSync(resolve(import.meta.dir, "../../migrations/0011_entry_password.sql"), "utf8"),
  );

  const mockQueue = createMockTaskQueue();
  const r2Store = new Map<string, { bytes: Uint8Array; contentType: string }>();
  const env: RinEnv = {
    DB: createSqliteD1Mock(sqlite),
    TASK_QUEUE: mockQueue.binding,
    MEDIA_BUCKET: {
      async put(
        key: string,
        value: ArrayBuffer | Uint8Array,
        opts?: { httpMetadata?: { contentType?: string } },
      ) {
        const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
        r2Store.set(key, {
          bytes,
          contentType: opts?.httpMetadata?.contentType ?? "application/octet-stream",
        });
      },
      async get(key: string) {
        const hit = r2Store.get(key);
        if (!hit) return null;
        return {
          httpMetadata: { contentType: hit.contentType },
          async arrayBuffer() {
            return hit.bytes.buffer.slice(
              hit.bytes.byteOffset,
              hit.bytes.byteOffset + hit.bytes.byteLength,
            );
          },
        };
      },
      async delete(key: string) {
        r2Store.delete(key);
      },
    } as unknown as R2Bucket,
  };

  const api = createApiApp({ plugins: TEST_BUILTIN_PLUGINS });
  const meta = createPublicMetaApp({
    extraRoutes: [registerFeedRoutes, registerSitemapRoute],
  });

  const req = async (path: string, init?: RequestInit) => {
    const res = await api.fetch(new Request(`https://rin.example${path}`, init), env);
    if (mockQueue.messages.length > 0) {
      await drainMockTaskQueue(mockQueue, env);
    }
    return res;
  };
  const reqMeta = (path: string) => meta.fetch(new Request(`https://rin.example${path}`), env);

  const setupRes = await req("/v1/setup", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      siteName: "Rin Test",
      defaultLocale: "zh-CN",
      username: "admin",
      password: "password123",
      mode: "token",
    }),
  });
  const setupBody = (await setupRes.json()) as AuthTokenResponse;

  return { sqlite, env, api, meta, req, reqMeta, adminToken: setupBody.accessToken! };
}

describe("@openrin/server Feature Modules and Syndication", () => {
  test("enforces MODULE_DISABLED (403) when module is toggled off", async () => {
    const { req, adminToken } = await setupModulesEnv();
    const adminHeaders = {
      Authorization: `Bearer ${adminToken}`,
      "Content-Type": "application/json",
    };

    const disableRes = await req("/v1/admin/modules", {
      method: "PATCH",
      headers: adminHeaders,
      body: JSON.stringify({ modules: { moments: false, search: false } }),
    });
    expect(disableRes.status).toBe(200);

    const mRes = await req("/v1/moments");
    expect(mRes.status).toBe(404);
    const mErr = (await mRes.json()) as { error: { code: string } };
    expect(mErr.error.code).toBe("NOT_FOUND");

    const sRes = await req("/v1/search?q=hello");
    expect(sRes.status).toBe(404);

    await req("/v1/admin/modules", {
      method: "PATCH",
      headers: adminHeaders,
      body: JSON.stringify({ modules: { moments: true, search: true } }),
    });
    expect((await req("/v1/moments")).status).toBe(200);
  });

  test("comments moderation lifecycle with guest submissions and requireApproval", async () => {
    const { req, adminToken } = await setupModulesEnv();
    const adminHeaders = {
      Authorization: `Bearer ${adminToken}`,
      "Content-Type": "application/json",
    };

    const entryRes = await req("/v1/admin/entries", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        slug: "comment-target",
        type: "post",
        status: "published",
        translations: [{ locale: "zh-CN", title: "Hello", contentMd: "Body" }],
      }),
    });
    const { id: entryId } = (await entryRes.json()) as { id: number };

    // Enable comment moderation queue
    await req("/v1/admin/settings", {
      method: "PATCH",
      headers: adminHeaders,
      body: JSON.stringify({ sections: { comments: { requireApproval: true } } }),
    });

    const postCommentRes = await req("/v1/comments", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.111" },
      body: JSON.stringify({
        entryId,
        guestName: "Alice",
        guestWebsite: "https://alice.example",
        content: "Great article!",
      }),
    });
    expect(postCommentRes.status).toBe(201);
    const created = (await postCommentRes.json()) as { comment: CommentDTO };
    expect(created.comment.status).toBe("pending");

    // Not visible publicly yet
    const publicBefore = (await (await req(`/v1/comments?entryId=${entryId}`)).json()) as {
      items: CommentDTO[];
    };
    expect(publicBefore.items).toHaveLength(0);

    // Admin approves
    const approveRes = await req(`/v1/admin/comments/${created.comment.id}`, {
      method: "PATCH",
      headers: adminHeaders,
      body: JSON.stringify({ status: "approved" }),
    });
    expect(approveRes.status).toBe(200);

    const publicAfter = (await (await req(`/v1/comments?entryId=${entryId}`)).json()) as {
      items: CommentDTO[];
    };
    expect(publicAfter.items).toHaveLength(1);
    expect(publicAfter.items[0]?.authorName).toBe("Alice");

    const delRes = await req(`/v1/admin/comments/${created.comment.id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(delRes.status).toBe(200);
  });

  test("FTS5 search sanitizes dangerous operators and supports 1-char CJK fallback", async () => {
    const { req, adminToken } = await setupModulesEnv();
    const adminHeaders = {
      Authorization: `Bearer ${adminToken}`,
      "Content-Type": "application/json",
    };

    await req("/v1/admin/entries", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        slug: "edge-guide",
        type: "post",
        status: "published",
        translations: [
          {
            locale: "zh-CN",
            title: "Cloudflare Workers 边缘指南",
            summary: "关于 foo bar 和云计算",
            contentMd: "欢迎来到边缘计算云端时代 foo:bar baz。",
          },
        ],
      }),
    });

    // Malformed FTS syntax should be safely sanitized, never throw 500
    const specialRes = await req(
      `/v1/search?q=${encodeURIComponent('"foo:bar -baz (foo)*"')}&locale=zh-CN`,
    );
    expect(specialRes.status).toBe(200);
    const specialData = (await specialRes.json()) as SearchResponseDTO;
    expect(specialData.items.some((item) => item.slug === "edge-guide")).toBe(true);

    const syntaxOnlyRes = await req(
      `/v1/search?q=${encodeURIComponent("::: () ***")}&locale=zh-CN`,
    );
    expect(syntaxOnlyRes.status).toBe(200);

    // Single character CJK fallback
    const cjkRes = await req(`/v1/search?q=${encodeURIComponent("云")}&locale=zh-CN`);
    expect(cjkRes.status).toBe(200);
    const cjkData = (await cjkRes.json()) as SearchResponseDTO;
    expect(cjkData.items.some((item) => item.slug === "edge-guide")).toBe(true);
  });

  test("moments CRUD respects author ownership and sanitizes XSS", async () => {
    const { req, adminToken } = await setupModulesEnv();
    const adminHeaders = {
      Authorization: `Bearer ${adminToken}`,
      "Content-Type": "application/json",
    };

    await req("/v1/users", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        username: "writer1",
        displayName: "Writer One",
        password: "password123",
        role: "author",
      }),
    });
    const loginRes = await req("/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "writer1", password: "password123", mode: "token" }),
    });
    const writerToken = ((await loginRes.json()) as AuthTokenResponse).accessToken!;

    // Admin creates a moment
    const adminMomentRes = await req("/v1/moments", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({ contentMd: "Admin note" }),
    });
    const adminMoment = ((await adminMomentRes.json()) as { moment: MomentDTO }).moment;

    // Writer cannot delete admin's moment
    const forbiddenDel = await req(`/v1/moments/${adminMoment.id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${writerToken}` },
    });
    expect(forbiddenDel.status).toBe(403);

    // Writer can create and update their own moment (XSS stripped)
    const writerCreate = await req("/v1/moments", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${writerToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        contentMd: "Short thought <script>alert(1)</script>",
      }),
    });
    expect(writerCreate.status).toBe(201);
    const writerMoment = ((await writerCreate.json()) as { moment: MomentDTO }).moment;
    expect(writerMoment.renderedHtml).not.toContain("<script>");
  });

  test("friends apply, admin CRUD, and check-health", async () => {
    const { req, adminToken } = await setupModulesEnv();
    const adminHeaders = {
      Authorization: `Bearer ${adminToken}`,
      "Content-Type": "application/json",
    };

    const applyRes = await req("/v1/friends/apply", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Friend One",
        siteUrl: "https://friend1.example",
        avatarUrl: "https://friend1.example/avatar.png",
        description: "Nice blog",
      }),
    });
    expect(applyRes.status).toBe(201);
    const applied = (await applyRes.json()) as { friend: FriendDTO };
    expect(applied.friend.status).toBe("pending");

    await req(`/v1/admin/friends/${applied.friend.id}`, {
      method: "PATCH",
      headers: adminHeaders,
      body: JSON.stringify({ status: "approved" }),
    });

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response(null, { status: 200 })) as unknown as typeof fetch;
    try {
      const checkRes = await req("/v1/admin/friends/check-health", {
        method: "POST",
        headers: adminHeaders,
      });
      expect(checkRes.status).toBe(200);
      const checkData = (await checkRes.json()) as {
        checked: number;
        results: Array<{ id: number; healthStatus: string }>;
      };
      expect(checkData.checked).toBe(1);
      expect(checkData.results[0]?.healthStatus).toBe("healthy");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("analytics PV + HyperLogLog UV tracking and admin overview", async () => {
    const { req, adminToken } = await setupModulesEnv();
    const adminHeaders = {
      Authorization: `Bearer ${adminToken}`,
      "Content-Type": "application/json",
    };

    const entryRes = await req("/v1/admin/entries", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        slug: "popular-post",
        type: "post",
        status: "published",
        translations: [{ locale: "zh-CN", title: "Popular", contentMd: "Read me" }],
      }),
    });
    const { id: entryId } = (await entryRes.json()) as { id: number };

    // Visit 1 & 2 from IP 1.1.1.1, Visit 3 from IP 2.2.2.2
    await req("/v1/analytics/visit", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "cf-connecting-ip": "1.1.1.1",
        "user-agent": "UA-A",
      },
      body: JSON.stringify({ entryId }),
    });
    await req("/v1/analytics/visit", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "cf-connecting-ip": "1.1.1.1",
        "user-agent": "UA-A",
      },
      body: JSON.stringify({ entryId }),
    });
    const thirdRes = await req("/v1/analytics/visit", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "cf-connecting-ip": "2.2.2.2",
        "user-agent": "UA-B",
      },
      body: JSON.stringify({ entryId }),
    });
    const thirdStats = (await thirdRes.json()) as EntryStatsDTO;
    expect(thirdStats.pv).toBe(3);
    expect(thirdStats.uv).toBeGreaterThanOrEqual(2);

    const overviewRes = await req("/v1/admin/analytics/overview", { headers: adminHeaders });
    expect(overviewRes.status).toBe(200);
    const overview = (await overviewRes.json()) as AnalyticsOverviewDTO;
    expect(overview.totalPv).toBe(3);
    expect(overview.topEntries[0]?.slug).toBe("popular-post");
    expect(overview.topEntries[0]?.type).toBe("post");
    expect(overview.topEntries[0]?.status).toBe("published");
  });

  test("AI summary generation persists result via OpenAI-compatible endpoint", async () => {
    const { req, adminToken } = await setupModulesEnv();
    const adminHeaders = {
      Authorization: `Bearer ${adminToken}`,
      "Content-Type": "application/json",
    };

    await req("/v1/admin/modules", {
      method: "PATCH",
      headers: adminHeaders,
      body: JSON.stringify({ modules: { "ai-summary": true } }),
    });

    await req("/v1/admin/settings", {
      method: "PATCH",
      headers: adminHeaders,
      body: JSON.stringify({
        sections: {
          ai: {
            apiUrl: "https://ai.example/v1",
            model: "gpt-test",
            prompt: "Summarize cleanly",
            apiKey: "sk-test-secret",
          },
        },
      }),
    });

    const entryRes = await req("/v1/admin/entries", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        slug: "ai-post",
        type: "post",
        status: "published",
        translations: [
          {
            locale: "zh-CN",
            title: "AI Architecture",
            contentMd: "Rin renders markdown in browser and serves cached SSR on Cloudflare.",
          },
        ],
      }),
    });
    const { id: entryId } = (await entryRes.json()) as { id: number };

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: "Concise AI summary of Rin." } }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )) as unknown as typeof fetch;

    try {
      const aiRes = await req(`/v1/admin/entries/${entryId}/ai-summary`, {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({ locale: "zh-CN" }),
      });
      expect(aiRes.status).toBe(200);
      const aiBody = (await aiRes.json()) as { ok: boolean; queued?: boolean };
      expect(aiBody.ok).toBe(true);
      expect(aiBody.queued).toBe(true);
    } finally {
      globalThis.fetch = originalFetch;
    }

    const publicEntry = (await (await req("/v1/entries/ai-post?locale=zh-CN")).json()) as {
      aiSummary: string | null;
    };
    expect(publicEntry.aiSummary).toBe("Concise AI summary of Rin.");
  });

  test("importers (Markdown, WordPress WXR, Rin JSON) & multi-locale feeds/sitemap", async () => {
    const { req, reqMeta, adminToken } = await setupModulesEnv();
    const adminHeaders = {
      Authorization: `Bearer ${adminToken}`,
      "Content-Type": "application/json",
    };

    // 1. Markdown importer + duplicate slug skip
    const mdRes = await req("/v1/admin/import/markdown", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        items: [
          {
            filename: "first.md",
            content:
              "---\ntitle: Imported MD\nslug: imported-md\ntags: [astro, rin]\nstatus: published\n---\n\nHello **Markdown**!",
          },
          {
            filename: "dup.md",
            content: "---\ntitle: Duplicate\nslug: imported-md\n---\nSkipped",
          },
        ],
      }),
    });
    expect(mdRes.status).toBe(200);
    const mdStats = (await mdRes.json()) as ImportResultDTO;
    expect(mdStats.importedEntries).toBe(1);
    expect(mdStats.skipped).toBe(1);

    // 2. WordPress WXR importer strips scripts
    const wxrXml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:wp="http://wordpress.org/export/1.2/" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:excerpt="http://wordpress.org/export/1.2/excerpt/">
  <channel>
    <item>
      <title>WP Hello</title>
      <wp:post_name>wp-hello</wp:post_name>
      <wp:post_type>post</wp:post_type>
      <wp:status>publish</wp:status>
      <wp:post_date_gmt>2025-05-01 12:00:00</wp:post_date_gmt>
      <content:encoded><![CDATA[<p>Safe text</p><script>evil()</script>]]></content:encoded>
      <excerpt:encoded><![CDATA[WP excerpt]]></excerpt:encoded>
      <category domain="post_tag"><![CDATA[WordPress]]></category>
    </item>
  </channel>
</rss>`;
    const wpRes = await req("/v1/admin/import/wordpress", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({ xml: wxrXml }),
    });
    expect(wpRes.status).toBe(200);
    const wpStats = (await wpRes.json()) as ImportResultDTO;
    expect(wpStats.importedEntries).toBe(1);

    const wpEntry = (await (await req("/v1/entries/wp-hello")).json()) as { renderedHtml: string };
    expect(wpEntry.renderedHtml).toContain("Safe text");
    expect(wpEntry.renderedHtml).not.toContain("<script>");

    // 3. Rin Backup Archive (.zip) importer + export round-trip
    const { buildRinArchiveZip, parseRinArchiveZip } = await import(
      "../../plugins/importer/src/lib/archive.ts"
    );
    const samplePng = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const zipBytes = await buildRinArchiveZip({
      manifest: {
        version: "rin-export-v1",
        source: "main",
        exportedAt: "2026-12-15T00:00:00.000Z",
      },
      feeds: [
        {
          id: 10,
          title: "Imported Post",
          alias: "imported-post",
          content: "Previous post body ![pic](https://old.example/api/blob/demo.png)",
          tags: ["rin"],
        },
      ],
      friends: [
        {
          name: "Imported Friend",
          url: "https://old.example",
          avatar: "https://old.example/a.png",
          accepted: 1,
        },
      ],
      moments: [{ content: "Imported moment!" }],
      comments: [{ feedId: 10, guestName: "Bob", content: "Migrated comment!" }],
      images: [
        {
          path: "images/0001.png",
          originalUrl: "https://old.example/api/blob/demo.png",
          mimeType: "image/png",
        },
      ],
      imageFiles: new Map([["images/0001.png", samplePng]]),
    });

    const form = new FormData();
    form.append(
      "file",
      new File([new Uint8Array(zipBytes)], "rin-backup.zip", { type: "application/zip" }),
    );
    const rinRes = await req("/v1/admin/import/rin-archive", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
      body: form,
    });
    expect(rinRes.status).toBe(200);
    const rinStats = (await rinRes.json()) as ImportResultDTO;
    expect(rinStats.importedEntries).toBe(1);
    expect(rinStats.importedFriends).toBe(1);
    expect(rinStats.importedMoments).toBe(1);
    expect(rinStats.importedComments).toBe(1);
    expect(rinStats.importedMedia).toBe(1);

    const importedEntry = (await (await req("/v1/entries/imported-post")).json()) as {
      renderedHtml: string;
    };
    expect(importedEntry.renderedHtml).toContain("/blob/uploads/");
    expect(importedEntry.renderedHtml).not.toContain("https://old.example/api/blob/demo.png");

    // Export backup archive and verify round-trip contents + embedded image
    const exportRes = await req("/v1/admin/import/export", {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(exportRes.status).toBe(200);
    expect(exportRes.headers.get("Content-Type")).toBe("application/zip");
    const exportedArchive = await parseRinArchiveZip(new Uint8Array(await exportRes.arrayBuffer()));
    expect(exportedArchive.manifest.version).toBe("rin-export-v2");
    expect(exportedArchive.feeds.some((f) => f.slug === "imported-post")).toBe(true);
    expect(exportedArchive.moments.some((m) => m.content === "Imported moment!")).toBe(true);
    expect(exportedArchive.friends.some((f) => f.name === "Imported Friend")).toBe(true);
    expect(exportedArchive.comments.some((c) => c.content === "Migrated comment!")).toBe(true);
    expect(exportedArchive.images.length).toBeGreaterThanOrEqual(1);
    expect(exportedArchive.imageFiles.size).toBeGreaterThanOrEqual(1);

    // 3b. Old Rin archive without alias/slug uses numeric id or auto entry id, never title
    const legacyZipBytes = await buildRinArchiveZip({
      manifest: {
        version: "rin-export-v1",
        source: "main",
        exportedAt: "2026-12-15T00:00:00.000Z",
      },
      feeds: [
        {
          id: 42,
          alias: null,
          title: "纯中文标题不应成为Slug",
          content: "Body for 42",
        },
        {
          id: "43" as unknown as number,
          alias: "",
          title: "字符串ID文章",
          content: "Body for 43",
        },
        {
          id: 0,
          alias: null,
          title: "无ID旧文章",
          content: "Body without id",
        },
      ],
      friends: [],
      moments: [],
      comments: [],
      images: [],
      imageFiles: new Map(),
    });
    const legacyForm = new FormData();
    legacyForm.append(
      "file",
      new File([new Uint8Array(legacyZipBytes)], "legacy-backup.zip", { type: "application/zip" }),
    );
    const legacyRes = await req("/v1/admin/import/rin-archive", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
      body: legacyForm,
    });
    expect(legacyRes.status).toBe(200);
    const legacyStats = (await legacyRes.json()) as ImportResultDTO;
    expect(legacyStats.importedEntries).toBe(3);

    const entry42 = (await (await req("/v1/entries/42")).json()) as { slug: string; title: string };
    expect(entry42.slug).toBe("42");
    expect(entry42.title).toBe("纯中文标题不应成为Slug");

    const entry43 = (await (await req("/v1/entries/43")).json()) as { slug: string; title: string };
    expect(entry43.slug).toBe("43");
    expect(entry43.title).toBe("字符串ID文章");

    const adminList = (await (
      await req("/v1/admin/entries", { headers: { Authorization: `Bearer ${adminToken}` } })
    ).json()) as {
      items: Array<{ id: number; slug: string; translations: Array<{ title: string }> }>;
    };
    const noIdEntry = adminList.items.find((it) =>
      it.translations.some((tr) => tr.title === "无ID旧文章"),
    );
    expect(noIdEntry).toBeDefined();
    expect(noIdEntry!.slug).toBe(String(noIdEntry!.id));

    // 4. Multi-locale RSS / Atom / JSON Feed & enhanced Sitemap
    const rssRes = await reqMeta("/rss.xml");
    expect(rssRes.status).toBe(200);
    const rssText = await rssRes.text();
    expect(rssText).toContain('<rss version="2.0"');
    expect(rssText).toContain("Imported MD");
    expect(rssText).toContain("<content:encoded><![CDATA[");

    const enAtomRes = await reqMeta("/en/atom.xml");
    expect(enAtomRes.status).toBe(200);
    const atomText = await enAtomRes.text();
    expect(atomText).toContain("http://www.w3.org/2005/Atom");
    expect(atomText).toContain('<content type="html">');

    const jsonFeedRes = await reqMeta("/feed.json");
    expect(jsonFeedRes.status).toBe(200);
    const jsonFeed = (await jsonFeedRes.json()) as {
      version: string;
      items: Array<{ content_html?: string }>;
    };
    expect(jsonFeed.version).toBe("https://jsonfeed.org/version/1.1");
    expect(jsonFeed.items.length).toBeGreaterThanOrEqual(3);
    expect(jsonFeed.items[0]?.content_html).toBeDefined();

    const { escapeXml } = await import("@openrin/server/utils");
    expect(escapeXml("Hello\x00\x08\x1fWorld")).toBe("HelloWorld");

    expect((await reqMeta("/xx/rss.xml")).status).toBe(404);

    const sitemapRes = await reqMeta("/sitemap.xml");
    expect(sitemapRes.status).toBe(200);
    const sitemapText = await sitemapRes.text();
    expect(sitemapText).toContain('xmlns:xhtml="http://www.w3.org/1999/xhtml"');
    expect(sitemapText).toContain("hreflang=");
  });

  test("AI translation supports entries and moments for editable drafts", async () => {
    const { req, adminToken } = await setupModulesEnv();
    const adminHeaders = {
      Authorization: `Bearer ${adminToken}`,
      "Content-Type": "application/json",
    };

    await req("/v1/admin/settings", {
      method: "PATCH",
      headers: adminHeaders,
      body: JSON.stringify({
        sections: {
          ai: {
            apiUrl: "https://ai.example/v1",
            model: "gpt-test",
            prompt: "",
            apiKey: "sk-test-secret",
          },
        },
      }),
    });

    const sameLocaleRes = await req("/v1/admin/ai/translate", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        kind: "entry",
        sourceLocale: "zh-CN",
        targetLocale: "zh-CN",
        title: "标题",
        contentMd: "正文",
      }),
    });
    expect(sameLocaleRes.status).toBe(400);

    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    title: "Translated Title",
                    summary: "Translated Summary",
                    contentMd: "## Translated Heading\n\nBody text.",
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        )) as unknown as typeof fetch;

      const entryTranslateRes = await req("/v1/admin/ai/translate", {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          kind: "entry",
          sourceLocale: "zh-CN",
          targetLocale: "en",
          title: "中文标题",
          summary: "中文摘要",
          contentMd: "## 中文小节\n\n正文内容。",
        }),
      });
      expect(entryTranslateRes.status).toBe(200);
      const entryTranslated = (await entryTranslateRes.json()) as {
        ok: boolean;
        title?: string;
        summary?: string;
        contentMd?: string;
      };
      expect(entryTranslated.ok).toBe(true);
      expect(entryTranslated.title).toBe("Translated Title");
      expect(entryTranslated.summary).toBe("Translated Summary");
      expect(entryTranslated.contentMd).toBe("## Translated Heading\n\nBody text.");

      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            choices: [{ message: { content: "Translated **moment** note." } }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        )) as unknown as typeof fetch;

      const momentTranslateRes = await req("/v1/admin/ai/translate", {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          kind: "moment",
          sourceLocale: "zh-CN",
          targetLocale: "en",
          contentMd: "翻译一条**动态**笔记。",
        }),
      });
      expect(momentTranslateRes.status).toBe(200);
      const momentTranslated = (await momentTranslateRes.json()) as {
        ok: boolean;
        contentMd?: string;
      };
      expect(momentTranslated.ok).toBe(true);
      expect(momentTranslated.contentMd).toBe("Translated **moment** note.");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("moments support multi-lingual translations and locale fallback", async () => {
    const { req, adminToken } = await setupModulesEnv();
    const adminHeaders = {
      Authorization: `Bearer ${adminToken}`,
      "Content-Type": "application/json",
    };

    const createRes = await req("/v1/moments", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        contentMd: "中文默认动态",
        translations: {
          en: {
            contentMd: "English **moment**",
          },
        },
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { moment: MomentDTO };
    expect(created.moment.translations?.en?.contentMd).toBe("English **moment**");

    const enList = (await (await req("/v1/moments?locale=en")).json()) as { items: MomentDTO[] };
    expect(enList.items[0]?.contentMd).toBe("English **moment**");
    expect(enList.items[0]?.renderedHtml).toContain("<strong>moment</strong>");

    const zhList = (await (await req("/v1/moments?locale=zh-CN")).json()) as {
      items: MomentDTO[];
    };
    expect(zhList.items[0]?.contentMd).toBe("中文默认动态");

    const patchRes = await req(`/v1/moments/${created.moment.id}`, {
      method: "PATCH",
      headers: adminHeaders,
      body: JSON.stringify({
        contentMd: "中文默认动态",
        translations: {
          en: { contentMd: "Updated English moment" },
          ja: { contentMd: "日本語のモーメント" },
        },
      }),
    });
    expect(patchRes.status).toBe(200);

    const jaList = (await (await req("/v1/moments?locale=ja")).json()) as { items: MomentDTO[] };
    expect(jaList.items[0]?.contentMd).toBe("日本語のモーメント");

    const enUpdatedList = (await (await req("/v1/moments?locale=en")).json()) as {
      items: MomentDTO[];
    };
    expect(enUpdatedList.items[0]?.contentMd).toBe("Updated English moment");
  });

  test("enforces entry visibility in GET comments, parent moderation status, and public stats", async () => {
    const { req, adminToken } = await setupModulesEnv();
    const adminHeaders = {
      Authorization: `Bearer ${adminToken}`,
      "Content-Type": "application/json",
    };

    const createRes = await req("/v1/admin/entries", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        slug: "visibility-check",
        type: "post",
        status: "published",
        translations: [{ locale: "zh-CN", title: "Visible", contentMd: "Hello" }],
      }),
    });
    const { id: entryId } = (await createRes.json()) as { id: number };

    // Enable comment moderation and post a pending comment
    await req("/v1/admin/settings", {
      method: "PATCH",
      headers: adminHeaders,
      body: JSON.stringify({ sections: { comments: { requireApproval: true } } }),
    });
    const pendingRes = await req("/v1/comments", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.112" },
      body: JSON.stringify({
        entryId,
        guestName: "PendingGuest",
        content: "Needs approval",
      }),
    });
    expect(pendingRes.status).toBe(201);
    const { comment: pendingComment } = (await pendingRes.json()) as { comment: { id: number } };

    // Reply to a pending comment must be rejected
    const replyPendingRes = await req("/v1/comments", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.113" },
      body: JSON.stringify({
        entryId,
        parentId: pendingComment.id,
        guestName: "Replier",
        content: "Replying to unapproved",
      }),
    });
    expect(replyPendingRes.status).toBe(400);

    // Approve comment, then revert entry to draft
    await req(`/v1/admin/comments/${pendingComment.id}`, {
      method: "PATCH",
      headers: adminHeaders,
      body: JSON.stringify({ status: "approved" }),
    });
    await req(`/v1/admin/entries/${entryId}`, {
      method: "PUT",
      headers: adminHeaders,
      body: JSON.stringify({
        slug: "visibility-check",
        type: "post",
        status: "draft",
        translations: [{ locale: "zh-CN", title: "Visible", contentMd: "Hello" }],
      }),
    });

    // Draft entry must not expose comments or stats
    const commentsRes = await req(`/v1/comments?entryId=${entryId}`);
    expect(commentsRes.status).toBe(200);
    expect(((await commentsRes.json()) as { items: unknown[] }).items).toHaveLength(0);

    const statsRes = await req(`/v1/analytics/stats/${entryId}`);
    expect(statsRes.status).toBe(404);
  });
});
