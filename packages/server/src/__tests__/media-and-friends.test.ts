import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { AuthTokenResponse, FriendDTO, MediaAssetDTO } from "@openrin/contracts";
import { createApiApp, createPublicMetaApp, type RinEnv } from "../index.ts";
import { createSqliteD1Mock } from "./d1-mock.ts";

function createMemoryR2() {
  const store = new Map<string, { body: Uint8Array; contentType?: string }>();
  const bucket = {
    async put(
      key: string,
      value: ArrayBuffer | Uint8Array | string,
      opts?: { httpMetadata?: { contentType?: string } },
    ) {
      const bytes =
        typeof value === "string"
          ? new TextEncoder().encode(value)
          : value instanceof Uint8Array
            ? value
            : new Uint8Array(value);
      store.set(key, { body: bytes, contentType: opts?.httpMetadata?.contentType });
      return { key };
    },
    async get(key: string) {
      const item = store.get(key);
      if (!item) return null;
      return {
        body: item.body,
        httpMetadata: { contentType: item.contentType },
        async arrayBuffer() {
          return item.body.buffer.slice(
            item.body.byteOffset,
            item.body.byteOffset + item.body.byteLength,
          );
        },
      };
    },
    async head(key: string) {
      const item = store.get(key);
      return item ? { key, size: item.body.byteLength } : null;
    },
    async list() {
      return { objects: [], truncated: false };
    },
    async createMultipartUpload() {
      return {} as R2MultipartUpload;
    },
    async delete(key: string) {
      store.delete(key);
    },
  } as unknown as R2Bucket;
  return { store, bucket };
}

async function setupEnv() {
  const sqlite = new Database(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  sqlite.exec(
    readFileSync(resolve(import.meta.dir, "../../../db/migrations/0000_init.sql"), "utf8"),
  );
  sqlite.exec(
    readFileSync(
      resolve(import.meta.dir, "../../../db/migrations/0001_moment_translations.sql"),
      "utf8",
    ),
  );
  sqlite.exec(
    readFileSync(
      resolve(import.meta.dir, "../../../db/migrations/0002_entry_translation_order.sql"),
      "utf8",
    ),
  );

  const r2 = createMemoryR2();
  const env = { DB: createSqliteD1Mock(sqlite), blobs: r2.bucket } as RinEnv;
  const api = createApiApp();
  const req = (path: string, init?: RequestInit) =>
    api.fetch(new Request(`https://rin.example${path}`, init), env);

  const setupRes = await req("/v1/setup", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      siteName: "Rin Media Test",
      defaultLocale: "zh-CN",
      username: "admin",
      password: "supersecretpassword",
      mode: "token",
    }),
  });
  expect(setupRes.status).toBe(201);
  const token = ((await setupRes.json()) as AuthTokenResponse).accessToken!;

  return { sqlite, r2, req, env, token };
}

describe("Media categories, multi-source reference tags, and friend avatar Turnstile guard", () => {
  test("verifies Turnstile before storing friend avatar upload and tags friend source", async () => {
    const { sqlite, r2, req, token } = await setupEnv();

    // Enable Turnstile
    const enableTs = await req("/v1/admin/settings", {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        turnstile: { enabled: true, siteKey: "site-key-123", secretKey: "secret-key-123" },
      }),
    });
    expect(enableTs.status).toBe(200);

    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const formBlocked = new FormData();
    formBlocked.append("name", "Turnstile Friend");
    formBlocked.append("siteUrl", "https://friend.example");
    formBlocked.append("description", "Hello");
    formBlocked.append("avatarFile", new File([pngBytes], "icon.png", { type: "image/png" }));

    const blockedRes = await req("/v1/friends/apply", {
      method: "POST",
      body: formBlocked,
    });
    expect(blockedRes.status).toBe(400);
    expect(r2.store.size).toBe(0);
    const mediaCount = sqlite.query("SELECT COUNT(*) as c FROM media_assets").get() as {
      c: number;
    };
    expect(mediaCount.c).toBe(0);

    // Disable Turnstile and submit multipart friend application
    await req("/v1/admin/settings", {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        turnstile: { enabled: false, siteKey: "" },
      }),
    });

    const formOk = new FormData();
    formOk.append("name", "Alice Blog");
    formOk.append("siteUrl", "https://alice.example");
    formOk.append("description", "Nice blog");
    formOk.append("avatarFile", new File([pngBytes], "alice.png", { type: "image/png" }));

    const applyRes = await req("/v1/friends/apply", {
      method: "POST",
      body: formOk,
    });
    expect(applyRes.status).toBe(201);
    const createdFriend = ((await applyRes.json()) as { friend: FriendDTO }).friend;
    expect(createdFriend.avatarUrl.startsWith("/blob/")).toBe(true);
    expect(r2.store.size).toBe(1);

    const mediaRes = await req("/v1/admin/media", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(mediaRes.status).toBe(200);
    const items = ((await mediaRes.json()) as { items: MediaAssetDTO[] }).items;
    expect(items).toHaveLength(1);
    expect(items[0]!.categories).toEqual([]);
    expect(items[0]!.references).toEqual([
      { kind: "friend", id: createdFriend.id, label: "Alice Blog" },
    ]);
  });

  test("tracks multi-source tags and categories when favicon is also used in an entry", async () => {
    const { req, token } = await setupEnv();
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

    const upload = async (name: string) => {
      const form = new FormData();
      form.append("file", new File([pngBytes], name, { type: "image/png" }));
      const res = await req("/v1/admin/media/upload", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: form,
      });
      expect(res.status).toBe(201);
      return ((await res.json()) as { item: MediaAssetDTO }).item;
    };

    const faviconAsset = await upload("favicon.png");
    const avatarAsset = await upload("admin-avatar.png");

    await req("/v1/admin/settings", {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ siteFavicon: faviconAsset.url }),
    });

    await req("/v1/auth/profile", {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ avatarUrl: avatarAsset.url }),
    });

    const entryRes = await req("/v1/admin/entries", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        slug: "shared-favicon-post",
        type: "post",
        status: "published",
        translations: [
          {
            locale: "zh-CN",
            title: "引用站点图标的文章",
            summary: "",
            contentMd: `这里展示站点图标：![](${faviconAsset.url})`,
          },
        ],
      }),
    });
    expect(entryRes.status).toBe(201);
    const createdEntry = (await entryRes.json()) as { id: number };

    const mediaRes = await req("/v1/admin/media", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(mediaRes.status).toBe(200);
    const items = ((await mediaRes.json()) as { items: MediaAssetDTO[] }).items;

    const fav = items.find((item) => item.id === faviconAsset.id)!;
    expect(fav.referenceCount).toBe(2);
    expect(fav.categories).toEqual(["entry", "branding"]);
    expect(fav.references).toEqual([
      { kind: "entry", id: createdEntry.id, label: "引用站点图标的文章" },
      { kind: "site_favicon", label: "site.favicon" },
    ]);

    const userAv = items.find((item) => item.id === avatarAsset.id)!;
    expect(userAv.referenceCount).toBe(1);
    expect(userAv.categories).toEqual(["branding"]);
    expect(userAv.references?.[0]?.kind).toBe("user_avatar");
  });

  test("serves configured siteFavicon dynamically on /favicon.ico, /favicon.png, and /apple-touch-icon.png", async () => {
    const { req, env, token } = await setupEnv();
    const meta = createPublicMetaApp();
    const customBytes = new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4]);
    const fallbackBytes = new Uint8Array([137, 80, 78, 71, 9, 9, 9, 9]);

    const envWithAssets: RinEnv = {
      ...env,
      ASSETS: {
        async fetch() {
          return new Response(fallbackBytes, {
            status: 200,
            headers: {
              "Content-Type": "image/png",
              "Cache-Control": "public, max-age=31536000, immutable",
            },
          });
        },
      } as unknown as Fetcher,
    };

    // 1. Default unset siteFavicon falls back to ASSETS without immutable
    const defaultIco = await meta.fetch(
      new Request("https://rin.example/favicon.ico"),
      envWithAssets,
    );
    expect(defaultIco.status).toBe(200);
    expect(defaultIco.headers.get("Cache-Control")).not.toContain("immutable");
    expect(new Uint8Array(await defaultIco.arrayBuffer())).toEqual(fallbackBytes);

    // 2. Uploaded /blob/... siteFavicon is served directly with its Content-Type
    const form = new FormData();
    form.append("file", new File([customBytes], "site-icon.webp", { type: "image/webp" }));
    const uploadRes = await req("/v1/admin/media/upload", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: form,
    });
    expect(uploadRes.status).toBe(201);
    const uploaded = ((await uploadRes.json()) as { item: MediaAssetDTO }).item;

    await req("/v1/admin/settings", {
      method: "PATCH",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ siteFavicon: uploaded.url }),
    });

    for (const path of ["/favicon.ico", "/favicon.png", "/apple-touch-icon.png"]) {
      const res = await meta.fetch(new Request(`https://rin.example${path}`), envWithAssets);
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Type")).toBe("image/webp");
      expect(res.headers.get("Cache-Control")).not.toContain("immutable");
      expect(new Uint8Array(await res.arrayBuffer())).toEqual(customBytes);
    }

    // 3. External https:// siteFavicon redirects with 302 (not 301 immutable)
    await req("/v1/admin/settings", {
      method: "PATCH",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ siteFavicon: "https://cdn.example/custom-fav.png" }),
    });

    const extRes = await meta.fetch(new Request("https://rin.example/favicon.png"), envWithAssets);
    expect(extRes.status).toBe(302);
    expect(extRes.headers.get("Location")).toBe("https://cdn.example/custom-fav.png");
  });
});
