import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { strFromU8, unzipSync } from "fflate";
import { Hono } from "hono";
import { cleanupTestDB, setupTestApp } from "../../../tests/fixtures";
import type { Variables } from "../../core/hono-types";
import { ExportService } from "../export";

function getZipEntryCompressionMethod(zipBytes: Uint8Array, filename: string): number | null {
  const nameBytes = new TextEncoder().encode(filename);
  for (let i = 0; i + 30 + nameBytes.length <= zipBytes.length; i += 1) {
    // Local file header signature: 0x04034b50 (little-endian: 50 4b 03 04)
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

describe("ExportService", () => {
  let sqlite: Database;
  let env: Env;
  let app: Hono<{ Bindings: Env; Variables: Variables }>;

  beforeEach(async () => {
    const ctx = await setupTestApp(ExportService);
    sqlite = ctx.sqlite;
    env = ctx.env;
    app = ctx.app;

    sqlite.exec(`
      INSERT INTO users (id, username, openid, avatar, permission)
      VALUES (1, 'admin', 'gh_admin', 'admin.png', 1);
      INSERT INTO feeds (id, alias, title, summary, ai_summary, content, listed, draft, top, uid, created_at, updated_at)
      VALUES (10, 'hello-world', 'Hello World', 'Summary', 'AI Summary', 'Body ![pic](/api/blob/uploads/pic.png)', 1, 0, 1, 1, 1700000000, 1700000100);
      INSERT INTO hashtags (id, name, created_at, updated_at)
      VALUES (1, 'rin', 1700000000, 1700000000);
      INSERT INTO feed_hashtags (feed_id, hashtag_id, created_at, updated_at)
      VALUES (10, 1, 1700000000, 1700000000);
      INSERT INTO moments (id, content, uid, created_at, updated_at)
      VALUES (1, 'Moment text', 1, 1700000000, 1700000000);
      INSERT INTO comments (id, feed_id, content, guest_name, approved, created_at, updated_at)
      VALUES (1, 10, 'Nice post!', 'Alice', 1, 1700000000, 1700000000);
      INSERT INTO comments (id, feed_id, user_id, content, approved, created_at, updated_at)
      VALUES (2, 10, 1, 'Thanks!', 1, 1700000001, 1700000001);
      INSERT INTO friends (id, name, desc, avatar, url, uid, accepted, health, sort_order, created_at, updated_at)
      VALUES (1, 'Bob', 'Friend blog', '/api/blob/uploads/avatar.png', 'https://bob.example', 1, 1, 'ok', 1, 1700000000, 1700000000);
    `);

    const r2Objects = new Map<string, { bytes: Uint8Array; contentType: string }>([
      ["uploads/pic.png", { bytes: new Uint8Array([137, 80, 78, 71]), contentType: "image/png" }],
      ["uploads/avatar.png", { bytes: new Uint8Array([137, 80, 78, 71]), contentType: "image/png" }],
    ]);
    env.R2_BUCKET = {
      async get(key: string) {
        const hit = r2Objects.get(key);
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
    } as unknown as R2Bucket;
  });

  afterEach(() => {
    cleanupTestDB(sqlite);
  });

  it("rejects non-admin users with 403", async () => {
    const res = await app.request("/", { method: "GET" }, env);
    expect(res.status).toBe(403);
  });

  it("exports all feeds, aliases, tags, moments, comments, friends, and R2 images as rin-export-v1 .zip using STORE for raster images", async () => {
    const res = await app.request(
      "/",
      { method: "GET", headers: { Authorization: "Bearer mock_token_1" } },
      env,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/zip");

    const zipBytes = new Uint8Array(await res.arrayBuffer());
    const archive = unzipSync(zipBytes);
    const manifest = JSON.parse(strFromU8(archive["manifest.json"]!));
    expect(manifest.version).toBe("rin-export-v1");
    expect(manifest.source).toBe("main");

    const feedsData = JSON.parse(strFromU8(archive["feeds.json"]!));
    expect(feedsData).toHaveLength(1);
    expect(feedsData[0].type).toBe("post");
    expect(feedsData[0].alias).toBe("hello-world");
    expect(feedsData[0].tags).toEqual(["rin"]);

    const momentsData = JSON.parse(strFromU8(archive["moments.json"]!));
    expect(momentsData).toHaveLength(1);
    expect(momentsData[0].content).toBe("Moment text");

    const commentsData = JSON.parse(strFromU8(archive["comments.json"]!));
    expect(commentsData).toHaveLength(2);
    expect(commentsData[0].feedId).toBe(10);
    expect(commentsData[0].parentId).toBeNull();
    expect(commentsData[0].authorUsername).toBeNull();
    expect(commentsData[1].authorUsername).toBe("admin");
    expect(commentsData[1].parentId).toBeNull();

    const friendsData = JSON.parse(strFromU8(archive["friends.json"]!));
    expect(friendsData).toHaveLength(1);
    expect(friendsData[0].name).toBe("Bob");

    const imagesData = JSON.parse(strFromU8(archive["images.json"]!));
    expect(imagesData).toHaveLength(2);
    expect(archive[imagesData[0].path]).toBeDefined();
    expect(archive[imagesData[1].path]).toBeDefined();
    expect(getZipEntryCompressionMethod(zipBytes, imagesData[0].path)).toBe(0);
    expect(getZipEntryCompressionMethod(zipBytes, "feeds.json")).toBe(8);
  });

  it("supports selective export scopes and skips unselected sections and their images", async () => {
    const res = await app.request(
      "/?includeMoments=false&includeComments=false&includeFriends=false",
      { method: "GET", headers: { Authorization: "Bearer mock_token_1" } },
      env,
    );
    expect(res.status).toBe(200);

    const archive = unzipSync(new Uint8Array(await res.arrayBuffer()));
    expect(JSON.parse(strFromU8(archive["feeds.json"]!))).toHaveLength(1);
    expect(JSON.parse(strFromU8(archive["moments.json"]!))).toEqual([]);
    expect(JSON.parse(strFromU8(archive["comments.json"]!))).toEqual([]);
    expect(JSON.parse(strFromU8(archive["friends.json"]!))).toEqual([]);

    const imagesData = JSON.parse(strFromU8(archive["images.json"]!));
    expect(imagesData).toHaveLength(1);
    expect(imagesData[0].originalUrl).toBe("/api/blob/uploads/pic.png");
  });

  it("extracts inline base64 data:image URLs into binary zip files and reads S3_ACCESS_HOST directly from R2", async () => {
    // 1x1 PNG base64
    const pngB64 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    sqlite.exec(`
      UPDATE feeds SET content = 'Inline ![b64](data:image/png;base64,${pngB64}) and CDN ![cdn](https://your-image-domain.com/uploads/pic.png)' WHERE id = 10;
      UPDATE moments SET content = 'Same ![b64](data:image/png;base64,${pngB64})' WHERE id = 1;
    `);
    env.S3_ACCESS_HOST = "https://your-image-domain.com";

    const originalFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      return new Response("unexpected fetch", { status: 500 });
    }) as unknown as typeof fetch;

    try {
      const res = await app.request(
        "/",
        { method: "GET", headers: { Authorization: "Bearer mock_token_1" } },
        env,
      );
      expect(res.status).toBe(200);
      expect(fetchCalls).toBe(0);

      const archive = unzipSync(new Uint8Array(await res.arrayBuffer()));
      const feedsData = JSON.parse(strFromU8(archive["feeds.json"]!));
      const momentsData = JSON.parse(strFromU8(archive["moments.json"]!));
      expect(feedsData[0].content).not.toContain("data:image/");
      expect(feedsData[0].content).toContain("rin-inline://images/0001.png");
      expect(momentsData[0].content).toContain("rin-inline://images/0001.png");

      const imagesData = JSON.parse(strFromU8(archive["images.json"]!));
      const inlineEntry = imagesData.find(
        (img: { originalUrl: string }) => img.originalUrl === "rin-inline://images/0001.png",
      );
      expect(inlineEntry).toBeDefined();
      expect(archive[inlineEntry.path]!.byteLength).toBeGreaterThan(0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("skips all image fetching when includeImages=false", async () => {
    const res = await app.request(
      "/?includeImages=false",
      { method: "GET", headers: { Authorization: "Bearer mock_token_1" } },
      env,
    );
    expect(res.status).toBe(200);

    const archive = unzipSync(new Uint8Array(await res.arrayBuffer()));
    expect(JSON.parse(strFromU8(archive["images.json"]!))).toEqual([]);
  });
});
