import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fetchEntryPageFast } from "@openrin/blog-core/fast-reader";
import type { AuthTokenResponse, MediaAssetDTO } from "@openrin/contracts";
import { lookupBlurHashForUrl } from "@openrin/contracts/lite";
import { DEFAULT_PUBLIC_SITE_CONFIG } from "@openrin/core";
import { createApiApp, type RinEnv } from "@openrin/server";
import { mapEntrySummaryRows } from "../../../../packages/blog-core/src/fast-reader/entry-rows.ts";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import { TEST_BUILTIN_PLUGINS } from "../../../../tests/server/test-plugins.ts";
import { toMediaDto } from "../lib/media-constants.ts";
import { MEDIA_MIGRATIONS } from "../migrations.ts";
import {
  collectCandidateMediaUrls,
  fetchMediaMetadataForUrls,
  mediaEntryBatchContributor,
} from "../server/fast-reader.ts";

const VALID_BLURHASH = "LEHV6nWB2yk8pyo0adR*.7kCMdnj";
const VALID_BLURHASH_2 = "LGF5]+Yk^6#M@-5c,1J5@[or[Q6.";
const TINY_PNG = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

function createMockR2() {
  const store = new Map<string, Uint8Array>();
  const bucket = {
    async put(key: string, value: ArrayBuffer | Uint8Array | ReadableStream) {
      if (value instanceof Uint8Array) {
        store.set(key, value);
      } else if (value instanceof ArrayBuffer) {
        store.set(key, new Uint8Array(value));
      } else {
        const res = new Response(value);
        store.set(key, new Uint8Array(await res.arrayBuffer()));
      }
    },
    async get(key: string) {
      const body = store.get(key);
      return body ? { body } : null;
    },
    async head(key: string) {
      const body = store.get(key);
      return body ? { size: body.byteLength } : null;
    },
    async delete(keys: string | string[]) {
      for (const k of Array.isArray(keys) ? keys : [keys]) store.delete(k);
    },
  } as unknown as R2Bucket;
  return { bucket, store };
}

async function setupEnv(options?: { applyBlurhashMigration?: boolean }) {
  const sqlite = new Database(":memory:");
  for (const file of [
    "../../../../migrations/0000_init.sql",
    "../../../../migrations/0001_moment_translations.sql",
    "../../../../migrations/0002_entry_translation_order.sql",
    "../../../../migrations/0005_media_variants.sql",
  ]) {
    sqlite.exec(readFileSync(resolve(import.meta.dir, file), "utf8"));
  }
  if (options?.applyBlurhashMigration !== false) {
    const mig = MEDIA_MIGRATIONS.find((m) => m.name === "0002_media_blurhash.sql");
    expect(mig).toBeDefined();
    sqlite.exec(mig!.sql);
  }
  const { bucket } = createMockR2();
  const db = createSqliteD1Mock(sqlite);
  const env: RinEnv = {
    DB: db,
    MEDIA_BUCKET: bucket,
    JWT_SECRET: "blurhash-test-secret",
  };
  const api = createApiApp({ plugins: TEST_BUILTIN_PLUGINS });
  const req = (path: string, init?: RequestInit) =>
    api.fetch(new Request(`https://rin.example${path}`, init), env);

  const setup = (await (
    await req("/v1/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        siteName: "BlurHash Test",
        defaultLocale: "en",
        username: "admin",
        password: "password123",
        mode: "token",
      }),
    })
  ).json()) as AuthTokenResponse;

  return { sqlite, db, req, adminToken: setup.accessToken! };
}

describe("native BlurHash media persistence, backfill & fast reader", () => {
  test("0002_media_blurhash.sql migration adds blurhash column and toMediaDto maps empty to null", () => {
    const mig = MEDIA_MIGRATIONS.find((m) => m.name === "0002_media_blurhash.sql");
    expect(mig?.sql).toContain("ADD COLUMN blurhash TEXT DEFAULT '' NOT NULL");

    const withHash = toMediaDto({
      id: 1,
      key: "a.png",
      url: "/blob/a.png",
      mime_type: "image/png",
      size_bytes: 100,
      width: 10,
      height: 10,
      blurhash: VALID_BLURHASH,
      storage_backend: "r2",
      uploader_id: 1,
      created_at: "2026-12-19T00:00:00.000Z",
    });
    expect(withHash.blurhash).toBe(VALID_BLURHASH);

    const empty = toMediaDto({
      id: 2,
      key: "b.png",
      url: "/blob/b.png",
      mime_type: "image/png",
      size_bytes: 100,
      width: 10,
      height: 10,
      blurhash: "",
      storage_backend: "r2",
      uploader_id: 1,
      created_at: "2026-12-19T00:00:00.000Z",
    });
    expect(empty.blurhash).toBeNull();
  });

  test("upload endpoints persist valid blurhash and ignore invalid blurhash without failing", async () => {
    const { req, adminToken, sqlite } = await setupEnv();
    const authHeader = { Authorization: `Bearer ${adminToken}` };

    const validForm = new FormData();
    validForm.append("file", new File([TINY_PNG], "valid.png", { type: "image/png" }));
    validForm.append("width", "1");
    validForm.append("height", "1");
    validForm.append("blurhash", VALID_BLURHASH);

    const validRes = await req("/v1/admin/media/upload", {
      method: "POST",
      headers: authHeader,
      body: validForm,
    });
    expect(validRes.status).toBe(201);
    const validBody = (await validRes.json()) as { item: MediaAssetDTO };
    expect(validBody.item.blurhash).toBe(VALID_BLURHASH);

    const invalidForm = new FormData();
    invalidForm.append("file", new File([TINY_PNG], "invalid.png", { type: "image/png" }));
    invalidForm.append("blurhash", "not-a-valid-blurhash!!!");

    const invalidRes = await req("/v1/admin/media/upload", {
      method: "POST",
      headers: authHeader,
      body: invalidForm,
    });
    expect(invalidRes.status).toBe(201);
    const invalidBody = (await invalidRes.json()) as { item: MediaAssetDTO };
    expect(invalidBody.item.blurhash).toBeNull();

    // Presign + complete persists valid blurhash and ignores invalid blurhash
    const presignRes = await req("/v1/admin/media/presign", {
      method: "POST",
      headers: { ...authHeader, "Content-Type": "application/json" },
      body: JSON.stringify({
        filename: "signed.png",
        contentType: "image/png",
        sizeBytes: TINY_PNG.byteLength,
        blurhash: VALID_BLURHASH_2,
      }),
    });
    expect(presignRes.status).toBe(200);
    const presign = (await presignRes.json()) as {
      uploadUrl: string;
      headers: Record<string, string>;
      completeToken: string;
    };
    const putPath = presign.uploadUrl.replace(/^\/api(?=\/v1\/)/, "");
    const putRes = await req(putPath, {
      method: "PUT",
      headers: presign.headers,
      body: TINY_PNG,
    });
    expect(putRes.status).toBe(200);

    const completeRes = await req("/v1/admin/media/complete", {
      method: "POST",
      headers: { ...authHeader, "Content-Type": "application/json" },
      body: JSON.stringify({ completeToken: presign.completeToken }),
    });
    expect(completeRes.status).toBe(201);
    const completeBody = (await completeRes.json()) as { item: MediaAssetDTO };
    expect(completeBody.item.blurhash).toBe(VALID_BLURHASH_2);

    const badPresignRes = await req("/v1/admin/media/presign", {
      method: "POST",
      headers: { ...authHeader, "Content-Type": "application/json" },
      body: JSON.stringify({
        filename: "bad-signed.png",
        contentType: "image/png",
        sizeBytes: TINY_PNG.byteLength,
        blurhash: "bad".repeat(120),
      }),
    });
    expect(badPresignRes.status).toBe(200);

    const stored = sqlite
      .query("SELECT id, blurhash FROM media_assets ORDER BY id ASC")
      .all() as Array<{ id: number; blurhash: string }>;
    expect(stored[0]?.blurhash).toBe(VALID_BLURHASH);
    expect(stored[1]?.blurhash).toBe("");
    expect(stored[2]?.blurhash).toBe(VALID_BLURHASH_2);
  });

  test("blurhash-missing & blurhash-batch enforce auth, filter raster types, and persist in batch", async () => {
    const { req, adminToken, sqlite } = await setupEnv();
    const unauth = await req("/v1/admin/media/blurhash-missing");
    expect(unauth.status).toBe(401);

    const now = "2026-12-19T00:00:00.000Z";
    const insert = sqlite.prepare(
      "INSERT INTO media_assets (id, key, url, mime_type, size_bytes, width, height, blurhash, storage_backend, uploader_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'r2', 1, ?)",
    );
    insert.run(1, "1.png", "/blob/1.png", "image/png", 100, 800, 600, "", now);
    insert.run(2, "2.jpg", "/blob/2.jpg", "image/jpeg", 100, 800, 600, "", now);
    insert.run(3, "3.svg", "/blob/3.svg", "image/svg+xml", 100, 100, 100, "", now);
    insert.run(4, "4.gif", "/blob/4.gif", "image/gif", 100, 100, 100, "", now);
    insert.run(5, "5.webp", "/blob/5.webp", "image/webp", 100, 400, 300, VALID_BLURHASH, now);

    const authHeader = { Authorization: `Bearer ${adminToken}` };
    const missingRes = await req("/v1/admin/media/blurhash-missing?limit=200", {
      headers: authHeader,
    });
    expect(missingRes.status).toBe(200);
    const missing = (await missingRes.json()) as {
      items: Array<{ id: number }>;
      totalMissing: number;
      schemaReady: boolean;
    };
    expect(missing.schemaReady).toBe(true);
    expect(missing.totalMissing).toBe(2);
    expect(missing.items.map((i) => i.id)).toEqual([1, 2]);

    const afterRes = await req("/v1/admin/media/blurhash-missing?afterId=1&limit=10", {
      headers: authHeader,
    });
    const after = (await afterRes.json()) as { items: Array<{ id: number }>; totalMissing: number };
    expect(after.items.map((i) => i.id)).toEqual([2]);
    expect(after.totalMissing).toBe(2);

    const batchRes = await req("/v1/admin/media/blurhash-batch", {
      method: "POST",
      headers: { ...authHeader, "Content-Type": "application/json" },
      body: JSON.stringify({
        items: [
          { id: 1, blurhash: VALID_BLURHASH },
          { id: 2, blurhash: "invalid-blurhash" },
        ],
      }),
    });
    expect(batchRes.status).toBe(200);
    const batch = (await batchRes.json()) as {
      ok: boolean;
      updatedCount: number;
      skippedCount: number;
    };
    expect(batch.ok).toBe(true);
    expect(batch.updatedCount).toBe(1);
    expect(batch.skippedCount).toBe(1);

    const row1 = sqlite.query("SELECT blurhash FROM media_assets WHERE id = 1").get() as {
      blurhash: string;
    };
    const row2 = sqlite.query("SELECT blurhash FROM media_assets WHERE id = 2").get() as {
      blurhash: string;
    };
    expect(row1.blurhash).toBe(VALID_BLURHASH);
    expect(row2.blurhash).toBe("");
  });

  test("fast-reader returns blurhash lookup and falls back cleanly before migration", async () => {
    const { db, sqlite } = await setupEnv({ applyBlurhashMigration: false });
    sqlite
      .prepare(
        "INSERT INTO media_assets (id, key, url, mime_type, size_bytes, width, height, storage_backend, uploader_id, created_at) VALUES (1, 'pre.png', '/blob/pre.png', 'image/png', 100, 1200, 800, 'r2', 1, '2026-12-19T00:00:00.000Z')",
      )
      .run();

    const meta = await fetchMediaMetadataForUrls(db, ["/blob/pre.png"]);
    const found = lookupBlurHashForUrl("/blob/pre.png", meta.blurhashByUrl);
    expect(found?.width).toBe(1200);
    expect(found?.height).toBe(800);
    expect(found?.blurhash).toBeUndefined();
  });

  test("mapEntrySummaryRows and fetchEntryPageFast respect blurhashEnabled toggle", async () => {
    const { db, sqlite } = await setupEnv();
    const now = "2026-12-19T00:00:00.000Z";
    sqlite
      .prepare(
        "INSERT INTO media_assets (id, key, url, mime_type, size_bytes, width, height, blurhash, storage_backend, uploader_id, created_at) VALUES (1, 'cover.png', '/blob/cover.png', 'image/png', 100, 1600, 900, ?, 'r2', 1, ?)",
      )
      .run(VALID_BLURHASH, now);
    sqlite
      .prepare(
        "INSERT INTO entries (id, slug, type, status, author_id, cover_image, pinned, listed, published_at, created_at, updated_at) VALUES (1, 'hello', 'post', 'published', 1, '/blob/cover.png', 0, 1, ?, ?, ?)",
      )
      .run(now, now, now);
    sqlite
      .prepare(
        "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, toc_json, features_json, render_version, render_mode, plain_text, sort_order, updated_at) VALUES (1, 'en', 'Hello', 'Summary', 'md', '<p><img src=\"/blob/cover.png\" alt=\"pic\"></p>', '[]', '{}', 1, 'server', 'Hello', 0, ?)",
      )
      .run(now);

    const blurMap = new Map([
      ["/blob/cover.png", { blurhash: VALID_BLURHASH, width: 1600, height: 900 }],
    ]);
    const row = {
      id: 1,
      slug: "hello",
      type: "post",
      status: "published",
      pinned: 0,
      listed: 1,
      cover_image: "/blob/cover.png",
      published_at: now,
      updated_at: now,
      author_id: 1,
      username: "admin",
      display_name: "Admin",
      avatar_url: null,
    };
    const trMap = new Map([
      [1, [{ entry_id: 1, locale: "en", title: "Hello", summary: "Summary", ai_summary: null }]],
    ]);

    const enabledList = mapEntrySummaryRows({
      entryRows: [row],
      trByEntry: trMap,
      tagsByEntry: new Map(),
      variantsByUrl: new Map(),
      blurhashByUrl: blurMap,
      site: { ...DEFAULT_PUBLIC_SITE_CONFIG, blurhashEnabled: true },
      locale: "en",
      sqlTotal: 1,
    });
    expect(enabledList.items[0]?.coverBlurhash).toBe(VALID_BLURHASH);

    const disabledList = mapEntrySummaryRows({
      entryRows: [row],
      trByEntry: trMap,
      tagsByEntry: new Map(),
      variantsByUrl: new Map(),
      blurhashByUrl: blurMap,
      site: { ...DEFAULT_PUBLIC_SITE_CONFIG, blurhashEnabled: false },
      locale: "en",
      sqlTotal: 1,
    });
    expect(disabledList.items[0]?.coverBlurhash).toBeNull();

    const enabledBatch = await fetchEntryPageFast(
      db,
      "hello",
      { ...DEFAULT_PUBLIC_SITE_CONFIG, blurhashEnabled: true },
      { contributors: [mediaEntryBatchContributor] },
    );
    const enabledDetail = enabledBatch.buildEntry("en");
    expect(enabledDetail?.entry.coverBlurhash).toBe(VALID_BLURHASH);
    expect(enabledDetail?.entry.renderedHtml).toContain(`data-rin-blurhash="${VALID_BLURHASH}"`);

    const disabledBatch = await fetchEntryPageFast(
      db,
      "hello",
      { ...DEFAULT_PUBLIC_SITE_CONFIG, blurhashEnabled: false },
      { contributors: [mediaEntryBatchContributor] },
    );
    const disabledDetail = disabledBatch.buildEntry("en");
    expect(disabledDetail?.entry.coverBlurhash).toBeNull();
    expect(disabledDetail?.entry.renderedHtml).not.toContain("data-rin-blurhash");
  });

  test("collectCandidateMediaUrls expands /blob/_variants/* URLs back to parent /blob/* assets", () => {
    const rel = collectCandidateMediaUrls(["/blob/_variants/uploads/2026/12/hero.png/md.webp?v=1"]);
    expect(rel).toContain("/blob/_variants/uploads/2026/12/hero.png/md.webp");
    expect(rel).toContain("/blob/uploads/2026/12/hero.png");

    const abs = collectCandidateMediaUrls([
      "https://demo.openrin.org/blob/_variants/uploads/2026/12/hero.png/lg.webp",
    ]);
    expect(abs).toContain("/blob/uploads/2026/12/hero.png");
    expect(abs).toContain("https://demo.openrin.org/blob/uploads/2026/12/hero.png");
  });
});
