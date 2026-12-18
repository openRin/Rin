import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { RinEnv } from "@openrin/server";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import { createMockTaskQueue } from "../../../../tests/server/test-plugins.ts";
import {
  buildRinArchiveZip,
  extractImageUrlsFromText,
  extractInlineDataImagesToRelative,
  parseRinArchiveZip,
} from "../lib/archive.ts";
import {
  parseFrontmatter,
  rewriteRelativeRefsInText,
  serializeFrontmatter,
} from "../lib/archive-yaml.ts";
import { exportRinArchiveStream, importRinArchive } from "../lib/importer-archive.ts";
import { buildNativeZip, unzipNative } from "../lib/zip-native.ts";

function getZipEntryCompressionMethod(zipBytes: Uint8Array, filename: string): number | null {
  const nameBytes = new TextEncoder().encode(filename);
  for (let i = 0; i + 30 + nameBytes.length <= zipBytes.length; i += 1) {
    if (
      zipBytes[i] === 0x50 &&
      zipBytes[i + 1] === 0x4b &&
      zipBytes[i + 2] === 0x03 &&
      zipBytes[i + 3] === 0x04
    ) {
      const nameLen = zipBytes[i + 26]! | (zipBytes[i + 27]! << 8);
      if (nameLen === nameBytes.length) {
        let match = true;
        for (let j = 0; j < nameLen; j += 1) {
          if (zipBytes[i + 30 + j] !== nameBytes[j]) {
            match = false;
            break;
          }
        }
        if (match) {
          return zipBytes[i + 8]! | (zipBytes[i + 9]! << 8);
        }
      }
    }
  }
  return null;
}

function setupExportDb() {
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
  const d1 = createSqliteD1Mock(sqlite);
  return { sqlite, d1, db: d1, now };
}

function createMockR2Env(
  d1: D1Database,
  r2Store = new Map<string, { body: Uint8Array; contentType: string }>(),
) {
  return {
    DB: d1,
    TASK_QUEUE: createMockTaskQueue().binding,
    MEDIA_BUCKET: {
      get: async (key: string) => {
        const hit = r2Store.get(key);
        if (!hit) return null;
        return {
          body: new ReadableStream({
            start(controller) {
              controller.enqueue(hit.body);
              controller.close();
            },
          }),
          size: hit.body.byteLength,
          arrayBuffer: async () => hit.body.slice().buffer,
          httpMetadata: { contentType: hit.contentType },
          writeHttpMetadata: (h: Headers) => h.set("Content-Type", hit.contentType),
        };
      },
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
      delete: async (key: string) => {
        r2Store.delete(key);
      },
    } as unknown as R2Bucket,
  } as unknown as RinEnv;
}

describe("rin-export-v2 markdown folder archive", () => {
  test("serializeFrontmatter & parseFrontmatter handle colons, quotes, multi-line strings, and arrays", () => {
    const md = serializeFrontmatter(
      {
        id: 42,
        title: 'Hello: "World" & Friends',
        summary: "Line 1\nLine 2: details",
        tags: ["TypeScript", "Edge: Workers"],
        listed: true,
        cover: "./cover.png",
      },
      "# Heading\n\nBody with ![img](./0001.png)",
    );
    const parsed = parseFrontmatter(md);
    expect(parsed.data.id).toBe(42);
    expect(parsed.data.title).toBe('Hello: "World" & Friends');
    expect(parsed.data.summary).toBe("Line 1\nLine 2: details");
    expect(parsed.data.tags).toEqual(["TypeScript", "Edge: Workers"]);
    expect(parsed.data.listed).toBe(true);
    expect(parsed.data.cover).toBe("./cover.png");
    expect(parsed.body.trim()).toBe("# Heading\n\nBody with ![img](./0001.png)");
  });

  test("extractInlineDataImagesToRelative extracts and deduplicates base64 images to ./000N.ext", () => {
    const pngB64 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    let idx = 0;
    const dedupe = new Map<string, string>();
    const files: string[] = [];
    const alloc = (_mime: string, ext: string, _bytes: Uint8Array, key: string) => {
      const hit = dedupe.get(key);
      if (hit) return hit;
      idx += 1;
      const rel = `./${String(idx).padStart(4, "0")}.${ext}`;
      dedupe.set(key, rel);
      files.push(rel);
      return rel;
    };

    const md1 = extractInlineDataImagesToRelative(`![a](data:image/png;base64,${pngB64})`, alloc);
    const md2 = extractInlineDataImagesToRelative(`![b](data:image/png;base64,${pngB64})`, alloc);
    expect(md1).toBe("![a](./0001.png)");
    expect(md2).toBe("![b](./0001.png)");
    expect(files).toEqual(["./0001.png"]);
  });

  test("buildRinArchiveZip (v2) stores raster images with STORE (0) and markdown/json with DEFLATE (8)", async () => {
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
    const zipBytes = await buildRinArchiveZip({
      manifest: { version: "rin-export-v2", source: "next", exportedAt: "2026-12-16T00:00:00Z" },
      feeds: [{ id: 1, type: "post", slug: "hello", title: "Hello", content: "![x](./0001.png)" }],
      moments: [],
      comments: [],
      friends: [],
      images: [{ path: "posts/hello/0001.png", originalUrl: "./0001.png", mimeType: "image/png" }],
      imageFiles: new Map([["posts/hello/0001.png", pngBytes]]),
    });

    expect(getZipEntryCompressionMethod(zipBytes, "posts/hello/0001.png")).toBe(0);
    expect(getZipEntryCompressionMethod(zipBytes, "posts/hello/index.md")).toBe(8);
    const parsed = await parseRinArchiveZip(zipBytes);
    expect(parsed.manifest.version).toBe("rin-export-v2");
    expect(parsed.feeds[0]?.baseDir).toBe("posts/hello");
    expect(parsed.imageFiles.get("posts/hello/0001.png")).toEqual(pngBytes);
  });

  test("exportRinArchiveStream exports per-article Markdown folders with relative paths and round-trips without image collisions", async () => {
    const { sqlite, d1, db, now } = setupExportDb();
    const pngB64 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    const r2Store = new Map<string, { body: Uint8Array; contentType: string }>([
      ["uploads/cover-a.png", { body: new Uint8Array([1, 2, 3, 4]), contentType: "image/png" }],
      ["uploads/post-b.png", { body: new Uint8Array([5, 6, 7, 8]), contentType: "image/png" }],
      ["uploads/moment.png", { body: new Uint8Array([9, 10, 11, 12]), contentType: "image/png" }],
      ["uploads/friend.png", { body: new Uint8Array([13, 14, 15, 16]), contentType: "image/png" }],
    ]);

    sqlite
      .prepare(
        "INSERT INTO media_assets (key, url, mime_type, size_bytes, storage_backend, uploader_id, created_at) VALUES (?, ?, 'image/png', 4, 'r2', 1, ?)",
      )
      .run("uploads/cover-a.png", "/blob/uploads/cover-a.png", now);
    sqlite
      .prepare(
        "INSERT INTO media_assets (key, url, mime_type, size_bytes, storage_backend, uploader_id, created_at) VALUES (?, ?, 'image/png', 4, 'r2', 1, ?)",
      )
      .run("uploads/post-b.png", "/blob/uploads/post-b.png", now);
    sqlite
      .prepare(
        "INSERT INTO media_assets (key, url, mime_type, size_bytes, storage_backend, uploader_id, created_at) VALUES (?, ?, 'image/png', 4, 'r2', 1, ?)",
      )
      .run("uploads/moment.png", "/blob/uploads/moment.png", now);
    sqlite
      .prepare(
        "INSERT INTO media_assets (key, url, mime_type, size_bytes, storage_backend, uploader_id, created_at) VALUES (?, ?, 'image/png', 4, 'r2', 1, ?)",
      )
      .run("uploads/friend.png", "/blob/uploads/friend.png", now);

    // Post A: inline base64 + cover + en translation
    sqlite
      .prepare(
        "INSERT INTO entries (id, slug, type, status, listed, cover_image, author_id, created_at, updated_at) VALUES (1, 'post-a', 'post', 'published', 1, '/blob/uploads/cover-a.png', 1, ?, ?)",
      )
      .run(now, now);
    sqlite
      .prepare(
        "INSERT INTO entry_translations (id, entry_id, locale, title, summary, ai_summary, content_md, rendered_html, plain_text, toc_json, sort_order, updated_at) VALUES (1, 1, 'zh-CN', '文章 A', '摘要', '', ?, '<p></p>', '', '[]', 0, ?)",
      )
      .run(`正文 ![b64](data:image/png;base64,${pngB64})`, now);
    sqlite
      .prepare(
        "INSERT INTO entry_translations (id, entry_id, locale, title, summary, ai_summary, content_md, rendered_html, plain_text, toc_json, sort_order, updated_at) VALUES (2, 1, 'en', 'Post A', 'Summary', '', 'English body', '<p></p>', '', '[]', 1, ?)",
      )
      .run(now);

    // Post B: different ./0001.png bytes than Post A, plus Page
    sqlite
      .prepare(
        "INSERT INTO entries (id, slug, type, status, listed, author_id, created_at, updated_at) VALUES (2, 'post-b', 'post', 'published', 1, 1, ?, ?)",
      )
      .run(now, now);
    sqlite
      .prepare(
        "INSERT INTO entry_translations (id, entry_id, locale, title, summary, ai_summary, content_md, rendered_html, plain_text, toc_json, sort_order, updated_at) VALUES (3, 2, 'zh-CN', '文章 B', '', '', 'Body ![b](/blob/uploads/post-b.png)', '<p></p>', '', '[]', 0, ?)",
      )
      .run(now);
    sqlite
      .prepare(
        "INSERT INTO entries (id, slug, type, status, listed, author_id, created_at, updated_at) VALUES (3, 'about', 'page', 'published', 1, 1, ?, ?)",
      )
      .run(now, now);
    sqlite
      .prepare(
        "INSERT INTO entry_translations (id, entry_id, locale, title, summary, ai_summary, content_md, rendered_html, plain_text, toc_json, sort_order, updated_at) VALUES (4, 3, 'zh-CN', '关于', '', '', 'About page', '<p></p>', '', '[]', 0, ?)",
      )
      .run(now);

    // Moment + Friend + Comment
    sqlite
      .prepare(
        "INSERT INTO moments (id, author_id, content_md, rendered_html, media_json, translations_json, created_at, updated_at) VALUES (1, 1, 'Moment', '<p>Moment</p>', ?, '{}', ?, ?)",
      )
      .run(JSON.stringify(["/blob/uploads/moment.png"]), now, now);
    sqlite
      .prepare(
        "INSERT INTO friends (id, name, description, avatar_url, site_url, status, sort_order, created_at, updated_at) VALUES (1, 'Friend 1', 'Desc', '/blob/uploads/friend.png', 'https://f.example', 'approved', 0, ?, ?)",
      )
      .run(now, now);
    sqlite
      .prepare(
        "INSERT INTO comments (id, entry_id, guest_name, content, status, created_at, updated_at) VALUES (1, 1, 'Alice', 'Nice!', 'approved', ?, ?)",
      )
      .run(now, now);

    const env = createMockR2Env(d1, r2Store);
    const stream = await exportRinArchiveStream(db, env);
    const zipBytes = new Uint8Array(await new Response(stream).arrayBuffer());
    const archive = await unzipNative(zipBytes);

    const manifest = JSON.parse(Buffer.from(archive["manifest.json"]!).toString("utf8"));
    expect(manifest.version).toBe("rin-export-v2");
    expect(archive["posts/post-a/index.md"]).toBeDefined();
    expect(archive["posts/post-a/index.en.md"]).toBeDefined();
    expect(archive["posts/post-a/0001.png"]).toBeDefined();
    expect(archive["posts/post-a/cover.png"]).toBeDefined();
    expect(archive["posts/post-b/index.md"]).toBeDefined();
    expect(archive["posts/post-b/0001.png"]).toBeDefined();
    expect(archive["pages/about/index.md"]).toBeDefined();
    expect(archive["moments/0001/index.md"]).toBeDefined();
    expect(archive["moments/0001/0001.png"]).toBeDefined();
    expect(archive["friends/0001.png"]).toBeDefined();

    const postAMd = Buffer.from(archive["posts/post-a/index.md"]!).toString("utf8");
    expect(postAMd).toContain("./0001.png");
    expect(postAMd).toContain("cover: ./cover.png");
    expect(postAMd).not.toContain("rin-inline://");
    expect(postAMd).not.toContain("data:image/");

    const postBMd = Buffer.from(archive["posts/post-b/index.md"]!).toString("utf8");
    expect(postBMd).toContain("./0001.png");

    // Round-trip into a fresh DB -> Post A ./0001.png and Post B ./0001.png must NOT collide
    const target = setupExportDb();
    const targetR2 = new Map<string, { body: Uint8Array; contentType: string }>();
    const targetEnv = createMockR2Env(target.d1, targetR2);
    const stats = await importRinArchive({
      db: target.db,
      d1: target.d1,
      env: targetEnv,
      userId: 1,
      file: new File([zipBytes as unknown as BlobPart], "rin-backup.zip", {
        type: "application/zip",
      }),
      includeEntries: true,
      includeMoments: true,
      includeFriends: true,
      includeComments: true,
    });
    expect(stats.importedEntries).toBe(3);
    expect(stats.importedMoments).toBe(1);
    expect(stats.importedFriends).toBe(1);
    expect(stats.importedComments).toBe(1);
    expect(stats.importedMedia).toBe(5);

    const trA = target.sqlite
      .prepare(
        "SELECT t.content_md FROM entry_translations t INNER JOIN entries e ON t.entry_id = e.id WHERE e.slug = 'post-a' AND t.locale = 'zh-CN'",
      )
      .get() as { content_md: string };
    const trB = target.sqlite
      .prepare(
        "SELECT t.content_md FROM entry_translations t INNER JOIN entries e ON t.entry_id = e.id WHERE e.slug = 'post-b' AND t.locale = 'zh-CN'",
      )
      .get() as { content_md: string };
    expect(trA.content_md).toMatch(/\/blob\/uploads\//);
    expect(trB.content_md).toMatch(/\/blob\/uploads\//);
    expect(trA.content_md).not.toBe(trB.content_md.replace("Body ![b]", "正文 ![b64]"));
  });

  test("importRinArchive deduplicates identical images across folders via SHA-256 and imports manifest-less Markdown ZIPs", async () => {
    const sharedImg = new Uint8Array([137, 80, 78, 71, 9, 8, 7, 6]);
    const zipBytes = await buildNativeZip([
      {
        name: "posts/one/index.md",
        bytes: Buffer.from("---\ntitle: One\n---\n\n![img](./pic.png)\n", "utf8"),
        compress: true,
      },
      { name: "posts/one/pic.png", bytes: sharedImg, compress: false },
      {
        name: "posts/two/index.md",
        bytes: Buffer.from("---\ntitle: Two\n---\n\n![img](./pic.png)\n", "utf8"),
        compress: true,
      },
      { name: "posts/two/pic.png", bytes: sharedImg, compress: false },
    ]);

    const target = setupExportDb();
    const targetEnv = createMockR2Env(target.d1);
    const stats = await importRinArchive({
      db: target.db,
      d1: target.d1,
      env: targetEnv,
      userId: 1,
      file: new File([zipBytes as unknown as BlobPart], "markdown-folder.zip", {
        type: "application/zip",
      }),
      includeEntries: true,
      includeMoments: false,
      includeFriends: false,
      includeComments: false,
    });
    expect(stats.importedEntries).toBe(2);
    expect(stats.importedMedia).toBe(1);

    const tr1 = target.sqlite
      .prepare("SELECT content_md FROM entry_translations WHERE entry_id = 1")
      .get() as { content_md: string };
    const tr2 = target.sqlite
      .prepare("SELECT content_md FROM entry_translations WHERE entry_id = 2")
      .get() as { content_md: string };
    expect(tr1.content_md).toBe(tr2.content_md);
    expect(tr1.content_md).toMatch(/\/blob\/uploads\//);
  });

  test("preserves #blurhash fragments, recognizes angle-bracket & reference-style images, and never auto-promotes body images to coverImage (#615)", async () => {
    const md = [
      "![inline](./0001.png#blurhash=LEHV6nWB2yk8&width=800&height=600)",
      "![angle](<./0002.png#blurhash=LGF5]+Yk^6#M>)",
      "![ref-img][hero]",
      "",
      '[hero]: ./0003.png#blurhash=L6PZfSi_.AyE "Hero"',
      "[site]: https://example.com",
    ].join("\n");

    const extracted = extractImageUrlsFromText(md);
    expect(extracted).toEqual([
      "./0001.png#blurhash=LEHV6nWB2yk8&width=800&height=600",
      "./0002.png#blurhash=LGF5]+Yk^6#M",
      "./0003.png#blurhash=L6PZfSi_.AyE",
    ]);

    const rewritten = rewriteRelativeRefsInText(
      md,
      "posts/demo",
      new Map([
        ["posts/demo/0001.png", "/blob/uploads/1.png"],
        ["posts/demo/0002.png", "/blob/uploads/2.png"],
        ["posts/demo/0003.png", "https://media.example/3.png"],
      ]),
      new Map(),
    );
    expect(rewritten).toContain(
      "![inline](/blob/uploads/1.png#blurhash=LEHV6nWB2yk8&width=800&height=600)",
    );
    expect(rewritten).toContain("![angle](</blob/uploads/2.png#blurhash=LGF5]+Yk^6#M>)");
    expect(rewritten).toContain('[hero]: https://media.example/3.png#blurhash=L6PZfSi_.AyE "Hero"');
    expect(rewritten).toContain("[site]: https://example.com");

    // End-to-end import into fresh DB: no cover in frontmatter => cover_image MUST stay null
    const img1 = new Uint8Array([137, 80, 78, 71, 1, 1, 1, 1]);
    const img2 = new Uint8Array([137, 80, 78, 71, 2, 2, 2, 2]);
    const img3 = new Uint8Array([137, 80, 78, 71, 3, 3, 3, 3]);
    const zipBytes = await buildNativeZip([
      {
        name: "posts/no-cover/index.md",
        bytes: Buffer.from(`---\ntitle: No Cover Post\n---\n\n${md}\n`, "utf8"),
        compress: true,
      },
      { name: "posts/no-cover/0001.png", bytes: img1, compress: false },
      { name: "posts/no-cover/0002.png", bytes: img2, compress: false },
      { name: "posts/no-cover/0003.png", bytes: img3, compress: false },
    ]);

    const target = setupExportDb();
    const targetEnv = createMockR2Env(target.d1);
    const stats = await importRinArchive({
      db: target.db,
      d1: target.d1,
      env: targetEnv,
      userId: 1,
      file: new File([zipBytes as unknown as BlobPart], "v03-export.zip", {
        type: "application/zip",
      }),
      includeEntries: true,
      includeMoments: false,
      includeFriends: false,
      includeComments: false,
    });
    expect(stats.importedEntries).toBe(1);
    expect(stats.importedMedia).toBe(3);

    const entryRow = target.sqlite
      .prepare("SELECT cover_image FROM entries WHERE slug = 'no-cover'")
      .get() as { cover_image: string | null };
    expect(entryRow.cover_image).toBeNull();

    const trRow = target.sqlite
      .prepare("SELECT content_md FROM entry_translations WHERE entry_id = 1")
      .get() as { content_md: string };
    expect(trRow.content_md).toMatch(
      /\/blob\/uploads\/[^)]+\.png#blurhash=LEHV6nWB2yk8&width=800&height=600/,
    );
    expect(trRow.content_md).toMatch(/<\/blob\/uploads\/[^>]+#blurhash=LGF5\]\+Yk\^6#M>/);
    expect(trRow.content_md).toMatch(
      /\[hero\]: \/blob\/uploads\/[^\s]+#blurhash=L6PZfSi_\.AyE "Hero"/,
    );
  });
});
