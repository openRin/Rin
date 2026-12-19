import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { AuthTokenResponse, MediaAssetDTO } from "@openrin/contracts";
import { createApiApp, type RinEnv } from "@openrin/server";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import { TEST_BUILTIN_PLUGINS } from "../../../../tests/server/test-plugins.ts";
import { cleanupUnreferencedMediaAssets } from "../lib/media-batch-delete.ts";
import { extractReferencedMediaKeys } from "../lib/media-refs.ts";

function createMockR2() {
  const store = new Map<string, Uint8Array>();
  const bucket = {
    async put(key: string, value: ArrayBuffer | Uint8Array) {
      store.set(key, value instanceof Uint8Array ? value : new Uint8Array(value));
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

async function setupEnv() {
  const sqlite = new Database(":memory:");
  for (const file of [
    "../../../../migrations/0000_init.sql",
    "../../../../migrations/0001_moment_translations.sql",
    "../../../../migrations/0002_entry_translation_order.sql",
    "../../../../migrations/0005_media_variants.sql",
  ]) {
    sqlite.exec(readFileSync(resolve(import.meta.dir, file), "utf8"));
  }

  const d1 = createSqliteD1Mock(sqlite);
  const { bucket, store } = createMockR2();
  const env: RinEnv = {
    DB: d1,
    MEDIA_BUCKET: bucket,
    JWT_SECRET: "media-friends-cat-test-secret",
  };
  const api = createApiApp({ plugins: TEST_BUILTIN_PLUGINS });
  const req = (path: string, init?: RequestInit) =>
    api.fetch(new Request(`https://rin.example${path}`, init), env);

  const setup = (await (
    await req("/v1/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        siteName: "Media Friends Test",
        defaultLocale: "en",
        username: "admin",
        password: "password123",
        mode: "token",
      }),
    })
  ).json()) as AuthTokenResponse;

  const headers = {
    Authorization: `Bearer ${setup.accessToken!}`,
    "Content-Type": "application/json",
  };
  await req("/v1/admin/settings", {
    method: "PATCH",
    headers,
    body: JSON.stringify({ modules: { friends: true } }),
  });

  return { sqlite, d1, env, req, headers, adminToken: setup.accessToken!, r2Store: store };
}

describe("media friends category and live friend avatar reference tracking", () => {
  test("extractReferencedMediaKeys handles standalone extensionless and custom-host URLs", () => {
    const extless = extractReferencedMediaKeys(["https://cdn.example.com/avatar/abc123?v=2#top"]);
    expect(extless).toContain("https://cdn.example.com/avatar/abc123?v=2#top");
    expect(extless).toContain("https://cdn.example.com/avatar/abc123?v=2");
    expect(extless).toContain("https://cdn.example.com/avatar/abc123");
    expect(extless).toContain("avatar/abc123");

    const blobUrl = extractReferencedMediaKeys(["/blob/uploads/friend%20icon.svg?v=1"]);
    expect(blobUrl).toContain("/blob/uploads/friend%20icon.svg?v=1");
    expect(blobUrl).toContain("/blob/uploads/friend%20icon.svg");
    expect(blobUrl).toContain("uploads/friend%20icon.svg");
    expect(blobUrl).toContain("uploads/friend icon.svg");
  });

  test("localized SVG friend avatar is classified under friend category even when media_references is missing and refs_indexed=true", async () => {
    const { sqlite, req, headers, adminToken } = await setupEnv();

    const now = new Date().toISOString();
    sqlite
      .prepare(
        "INSERT OR REPLACE INTO site_settings (key, value_json, is_public, updated_at) VALUES ('media.refs_indexed', 'true', 0, ?)",
      )
      .run(now);

    const svgBytes = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><circle cx="16" cy="16" r="14" fill="#3366ff"/></svg>`;
    const form = new FormData();
    form.append("file", new File([svgBytes], "alice.svg", { type: "image/svg+xml" }));
    const uploadRes = await req("/v1/admin/media/upload", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
      body: form,
    });
    expect(uploadRes.status).toBe(201);
    const { item: svgAsset } = (await uploadRes.json()) as { item: MediaAssetDTO };

    const unusedForm = new FormData();
    unusedForm.append("file", new File([svgBytes], "orphan.svg", { type: "image/svg+xml" }));
    const unusedUploadRes = await req("/v1/admin/media/upload", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
      body: unusedForm,
    });
    expect(unusedUploadRes.status).toBe(201);
    const { item: orphanAsset } = (await unusedUploadRes.json()) as { item: MediaAssetDTO };

    const friendInsert = sqlite
      .prepare(
        "INSERT INTO friends (name, description, avatar_url, site_url, status, sort_order, health_status, created_at, updated_at) VALUES ('Alice', 'Friend SVG', ?, 'https://alice.example', 'approved', 0, 'unknown', ?, ?)",
      )
      .run(svgAsset.url, now, now);
    const friendId = Number(friendInsert.lastInsertRowid);

    // Ensure media_references has NO row for this friend (simulating legacy live DB state)
    sqlite.exec("DELETE FROM media_references;");

    const listRes = await req("/v1/admin/media", { headers });
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { items: MediaAssetDTO[] };

    const listedSvg = listBody.items.find((i) => i.id === svgAsset.id);
    expect(listedSvg).toBeDefined();
    expect(listedSvg!.referenceCount).toBe(1);
    expect(listedSvg!.references).toEqual([{ kind: "friend", id: friendId, label: "Alice" }]);
    expect(listedSvg!.categories).toContain("friend");

    const listedOrphan = listBody.items.find((i) => i.id === orphanAsset.id);
    expect(listedOrphan).toBeDefined();
    expect(listedOrphan!.referenceCount).toBe(0);
    expect(listedOrphan!.categories).toEqual([]);
  });

  test("unused-media cleanup never deletes an asset actively referenced by friends.avatar_url", async () => {
    const { sqlite, d1, env, req, headers, adminToken, r2Store } = await setupEnv();
    const now = new Date().toISOString();
    sqlite
      .prepare(
        "INSERT OR REPLACE INTO site_settings (key, value_json, is_public, updated_at) VALUES ('media.refs_indexed', 'true', 0, ?)",
      )
      .run(now);

    const svgBytes = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" fill="#00aa88"/></svg>`;
    const uploadSvg = async (name: string) => {
      const form = new FormData();
      form.append("file", new File([svgBytes], name, { type: "image/svg+xml" }));
      const res = await req("/v1/admin/media/upload", {
        method: "POST",
        headers: { Authorization: `Bearer ${adminToken}` },
        body: form,
      });
      expect(res.status).toBe(201);
      return ((await res.json()) as { item: MediaAssetDTO }).item;
    };

    const avatarAsset = await uploadSvg("friend-live.svg");
    const customExtlessAsset: MediaAssetDTO = {
      id: 9999,
      key: "avatars/custom-no-ext",
      url: "https://media.example.com/avatars/custom-no-ext?v=1",
      mimeType: "image/svg+xml",
      sizeBytes: 120,
      storageBackend: "r2",
      uploaderId: 1,
      createdAt: now,
    };
    sqlite
      .prepare(
        "INSERT INTO media_assets (id, key, url, mime_type, size_bytes, storage_backend, uploader_id, created_at) VALUES (?, ?, ?, ?, ?, 'r2', 1, ?)",
      )
      .run(
        customExtlessAsset.id,
        customExtlessAsset.key,
        customExtlessAsset.url,
        customExtlessAsset.mimeType,
        customExtlessAsset.sizeBytes,
        now,
      );
    const orphanAsset = await uploadSvg("orphan-delete.svg");

    sqlite
      .prepare(
        "INSERT INTO friends (name, description, avatar_url, site_url, status, sort_order, health_status, created_at, updated_at) VALUES ('Bob', 'Live avatar', ?, 'https://bob.example', 'approved', 0, 'unknown', ?, ?)",
      )
      .run(avatarAsset.url, now, now);
    sqlite
      .prepare(
        "INSERT INTO friends (name, description, avatar_url, site_url, status, sort_order, health_status, created_at, updated_at) VALUES ('Carol', 'Custom host', ?, 'https://carol.example', 'approved', 1, 'unknown', ?, ?)",
      )
      .run(customExtlessAsset.url, now, now);
    sqlite.exec("DELETE FROM media_references;");

    // Direct cleanupUnreferencedMediaAssets helper must protect live friends.avatar_url
    const directRes = await cleanupUnreferencedMediaAssets(d1, env, [
      avatarAsset.id,
      customExtlessAsset.id,
      orphanAsset.id,
    ]);
    expect(directRes.deletedIds).toEqual([orphanAsset.id]);
    expect(r2Store.has(avatarAsset.key)).toBe(true);
    expect(r2Store.has(orphanAsset.key)).toBe(false);

    // POST /v1/admin/media/cleanup-unused must also protect live friends.avatar_url
    const orphan2 = await uploadSvg("orphan-route.svg");
    const routeRes = await req("/v1/admin/media/cleanup-unused", {
      method: "POST",
      headers,
    });
    expect(routeRes.status).toBe(200);
    const routeBody = (await routeRes.json()) as { deletedIds: number[] };
    expect(routeBody.deletedIds).toEqual([orphan2.id]);
    expect(r2Store.has(avatarAsset.key)).toBe(true);
  });

  test("deleting a friend (single and batch) clears its media_references", async () => {
    const { sqlite, req, headers, adminToken } = await setupEnv();
    const svgBytes = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" fill="#ff6600"/></svg>`;
    const uploadSvg = async (name: string) => {
      const form = new FormData();
      form.append("file", new File([svgBytes], name, { type: "image/svg+xml" }));
      const res = await req("/v1/admin/media/upload", {
        method: "POST",
        headers: { Authorization: `Bearer ${adminToken}` },
        body: form,
      });
      expect(res.status).toBe(201);
      return ((await res.json()) as { item: MediaAssetDTO }).item;
    };

    const asset1 = await uploadSvg("f1.svg");
    const asset2 = await uploadSvg("f2.svg");
    const asset3 = await uploadSvg("f3.svg");

    const createFriend = async (name: string, avatarUrl: string, siteUrl: string) => {
      const res = await req("/v1/admin/friends", {
        method: "POST",
        headers,
        body: JSON.stringify({ name, description: "", avatarUrl, siteUrl, status: "approved" }),
      });
      expect(res.status).toBe(201);
      return ((await res.json()) as { friend: { id: number } }).friend.id;
    };

    const f1 = await createFriend("F1", asset1.url, "https://f1.example");
    const f2 = await createFriend("F2", asset2.url, "https://f2.example");
    const f3 = await createFriend("F3", asset3.url, "https://f3.example");

    const countRefs = (refId: number) =>
      (
        sqlite
          .prepare(
            "SELECT COUNT(*) AS cnt FROM media_references WHERE ref_kind = 'friend' AND ref_id = ?",
          )
          .get(refId) as { cnt: number }
      ).cnt;

    expect(countRefs(f1)).toBeGreaterThan(0);
    expect(countRefs(f2)).toBeGreaterThan(0);
    expect(countRefs(f3)).toBeGreaterThan(0);

    // Single delete
    const delOne = await req(`/v1/admin/friends/${f1}`, { method: "DELETE", headers });
    expect(delOne.status).toBe(200);
    expect(countRefs(f1)).toBe(0);
    expect(countRefs(f2)).toBeGreaterThan(0);

    // Batch delete
    const delBatch = await req("/v1/admin/friends/batch", {
      method: "POST",
      headers,
      body: JSON.stringify({ ids: [f2, f3], action: "delete" }),
    });
    expect(delBatch.status).toBe(200);
    expect(countRefs(f2)).toBe(0);
    expect(countRefs(f3)).toBe(0);
  });
});
