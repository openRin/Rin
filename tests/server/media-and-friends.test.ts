import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { FriendDTO } from "@openrin/blog-core/contracts";
import type { AuthTokenResponse, MediaAssetDTO } from "@openrin/contracts";
import { SETTING_KEYS } from "@openrin/core";
import { defineServerPlugin, type StoredTurnstilePublic } from "@openrin/plugin-kernel/server";
import { createApiApp, type RegisteredServerPluginEntry, type RinEnv } from "@openrin/server";
import { AppError } from "@openrin/server/errors";
import { createPublicMetaApp } from "@openrin/server/meta";
import { safeJsonParse } from "@openrin/server/utils";
import { createSqliteD1Mock } from "./d1-mock.ts";
import { createMockTaskQueue, drainMockTaskQueue, TEST_BUILTIN_PLUGINS } from "./test-plugins.ts";

const mockTurnstilePlugin = defineServerPlugin({
  id: "turnstile",
  defaultEnabled: true,
  apply(ctx) {
    ctx.provide("turnstile", {
      async verify() {},
      async verifyWithConfig(
        pub: StoredTurnstilePublic,
        secret: string,
        token: string | undefined,
      ) {
        if (pub.enabled && pub.siteKey.trim() && secret.trim() && !token?.trim()) {
          throw new AppError("VALIDATION_ERROR", 400, "turnstile.required");
        }
      },
    });
    ctx.on("admin:settings-sections", (sections) => [
      ...sections,
      {
        id: "turnstile",
        read({ byKey }) {
          const pub = safeJsonParse<StoredTurnstilePublic>(
            byKey.get(SETTING_KEYS.TURNSTILE_PUBLIC),
            { enabled: false, siteKey: "" },
          );
          const secret = safeJsonParse<string>(byKey.get(SETTING_KEYS.TURNSTILE_SECRET), "");
          return {
            enabled: Boolean(pub.enabled),
            siteKey: pub.siteKey ?? "",
            hasSecretKey: Boolean(secret),
          };
        },
        write({ input, updates }) {
          updates.push({
            key: SETTING_KEYS.TURNSTILE_PUBLIC,
            value: {
              enabled: Boolean(input.enabled),
              siteKey: String(input.siteKey ?? "").trim(),
            },
            isPublic: true,
          });
          const nextSecret = String(input.secretKey ?? "").trim();
          if (nextSecret) {
            updates.push({
              key: SETTING_KEYS.TURNSTILE_SECRET,
              value: nextSecret,
              isPublic: false,
            });
          }
        },
      },
    ]);
  },
});

const TEST_TURNSTILE_ENTRY: RegisteredServerPluginEntry = {
  id: "turnstile",
  defaultEnabled: true,
  manifest: {
    id: "turnstile",
    name: "Turnstile",
    description: "Mock Turnstile",
    defaultEnabled: true,
    slots: [],
    community: false,
  },
  load: () => mockTurnstilePlugin,
};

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
    async delete(keys: string | string[]) {
      for (const k of Array.isArray(keys) ? keys : [keys]) {
        store.delete(k);
      }
    },
  } as unknown as R2Bucket;
  return { store, bucket };
}

async function setupEnv() {
  const sqlite = new Database(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  sqlite.exec(readFileSync(resolve(import.meta.dir, "../../migrations/0000_init.sql"), "utf8"));
  sqlite.exec(
    readFileSync(resolve(import.meta.dir, "../../migrations/0001_moment_translations.sql"), "utf8"),
  );
  sqlite.exec(
    readFileSync(
      resolve(import.meta.dir, "../../migrations/0002_entry_translation_order.sql"),
      "utf8",
    ),
  );
  sqlite.exec(
    readFileSync(resolve(import.meta.dir, "../../migrations/0005_media_variants.sql"), "utf8"),
  );

  const r2 = createMemoryR2();
  const mockQueue = createMockTaskQueue();
  const env = {
    DB: createSqliteD1Mock(sqlite),
    blobs: r2.bucket,
    TASK_QUEUE: mockQueue.binding,
  } as RinEnv;
  const api = createApiApp({ plugins: [...TEST_BUILTIN_PLUGINS, TEST_TURNSTILE_ENTRY] });
  const req = async (path: string, init?: RequestInit) => {
    const res = await api.fetch(new Request(`https://rin.example${path}`, init), env);
    if (mockQueue.messages.length > 0) {
      await drainMockTaskQueue(mockQueue, env);
    }
    return res;
  };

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

  return { sqlite, r2, req, env, token, queue: mockQueue };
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
        sections: {
          turnstile: { enabled: true, siteKey: "site-key-123", secretKey: "secret-key-123" },
        },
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
        sections: {
          turnstile: { enabled: false, siteKey: "" },
        },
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
    expect(items[0]!.categories).toEqual(["friend"]);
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

    // 1. Default unset siteFavicon returns 404 with no-cache instead of serving a built-in fallback
    for (const path of ["/favicon.ico", "/favicon.png"]) {
      const defaultRes = await meta.fetch(new Request(`https://rin.example${path}`), envWithAssets);
      expect(defaultRes.status).toBe(404);
      expect(defaultRes.headers.get("Cache-Control")).toBe("no-cache");
    }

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

  test("stores derived variants without listing them standalone, serves ?w= from R2, supports batch compression, and deletes variants on asset delete", async () => {
    const { sqlite, r2, req, env, token, queue } = await setupEnv();
    const meta = createPublicMetaApp();

    const origBytes = new Uint8Array([137, 80, 78, 71, 1, 2, 3, 4, 5, 6, 7, 8]);
    const smBytes = new Uint8Array([82, 73, 70, 70, 1, 2]);
    const mdBytes = new Uint8Array([82, 73, 70, 70, 3, 4, 5]);

    // 1. Upload with pregenerated sm & md variants
    const form = new FormData();
    form.append("file", new File([origBytes], "photo.png", { type: "image/png" }));
    form.append("width", "1600");
    form.append("height", "900");
    form.append("variant_sm", new File([smBytes], "sm.webp", { type: "image/webp" }));
    form.append("variant_sm_w", "320");
    form.append("variant_sm_h", "180");
    form.append("variant_md", new File([mdBytes], "md.webp", { type: "image/webp" }));
    form.append("variant_md_w", "768");
    form.append("variant_md_h", "432");

    const uploadRes = await req("/v1/admin/media/upload", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: form,
    });
    expect(uploadRes.status).toBe(201);
    const uploaded = ((await uploadRes.json()) as { item: MediaAssetDTO }).item;
    expect(uploaded.width).toBe(1600);
    expect(uploaded.height).toBe(900);
    expect(uploaded.variants?.length).toBe(2);

    // 2. Media list only contains original asset, with variants nested
    const listRes = await req("/v1/admin/media", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as { items: MediaAssetDTO[] };
    expect(listJson.items.length).toBe(1);
    expect(listJson.items[0]?.variants?.map((v) => v.preset)).toEqual(["sm", "md"]);

    // 3. GET /blob/<key>?w=320 serves pregenerated sm variant, ?w=1440 cascades down to md when lg is missing
    const smRes = await meta.fetch(new Request(`https://rin.example${uploaded.url}?w=320`), env);
    expect(smRes.status).toBe(200);
    expect(smRes.headers.get("X-Rin-Image-Transform")).toBe("pregenerated-sm");
    expect(new Uint8Array(await smRes.arrayBuffer())).toEqual(smBytes);

    const lgFallbackRes = await meta.fetch(
      new Request(`https://rin.example${uploaded.url}?w=1440`),
      env,
    );
    expect(lgFallbackRes.status).toBe(200);
    expect(lgFallbackRes.headers.get("X-Rin-Image-Transform")).toBe("pregenerated-md");
    expect(new Uint8Array(await lgFallbackRes.arrayBuffer())).toEqual(mdBytes);

    // 4. Upload a small <= 320px asset (skipped by overwrite: false) and a normal unmeasured asset
    const tinyForm = new FormData();
    tinyForm.append("file", new File([origBytes], "tiny.png", { type: "image/png" }));
    tinyForm.append("width", "128");
    tinyForm.append("height", "128");
    const tinyRes = await req("/v1/admin/media/upload", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: tinyForm,
    });
    expect(tinyRes.status).toBe(201);
    const tinyAsset = ((await tinyRes.json()) as { item: MediaAssetDTO }).item;

    const form2 = new FormData();
    form2.append("file", new File([origBytes], "plain.png", { type: "image/png" }));
    const upload2Res = await req("/v1/admin/media/upload", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: form2,
    });
    expect(upload2Res.status).toBe(201);
    const uploaded2 = ((await upload2Res.json()) as { item: MediaAssetDTO }).item;

    const browserBatchRes = await req("/v1/admin/media/compress-batch", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ overwrite: false }),
    });
    expect(browserBatchRes.status).toBe(200);
    const browserBatchJson = (await browserBatchRes.json()) as {
      mode: string;
      pendingAssetIds?: number[];
    };
    expect(browserBatchJson.mode).toBe("browser");
    expect(browserBatchJson.pendingAssetIds).toEqual([uploaded2.id]);
    expect(browserBatchJson.pendingAssetIds).not.toContain(tinyAsset.id);

    const overwriteBatchRes = await req("/v1/admin/media/compress-batch", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ overwrite: true }),
    });
    const overwriteBatchJson = (await overwriteBatchRes.json()) as {
      pendingAssetIds?: number[];
    };
    expect(overwriteBatchJson.pendingAssetIds).toContain(tinyAsset.id);

    // 5. Upload variants via POST /:id/variants and verify cache_epoch bumps
    const epochBefore = (
      sqlite
        .prepare("SELECT value_json FROM site_settings WHERE key = 'cache.epoch' LIMIT 1")
        .get() as { value_json?: string } | undefined
    )?.value_json;
    const varForm = new FormData();
    varForm.append("variant_sm", new File([smBytes], "sm.webp", { type: "image/webp" }));
    varForm.append("variant_sm_w", "320");
    varForm.append("variant_sm_h", "180");
    varForm.append("sourceWidth", "640");
    varForm.append("sourceHeight", "360");
    const addVarRes = await req(`/v1/admin/media/${uploaded2.id}/variants`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: varForm,
    });
    expect(addVarRes.status).toBe(200);
    const addVarJson = (await addVarRes.json()) as { ok: boolean; variants: { preset: string }[] };
    expect(addVarJson.ok).toBe(true);
    expect(addVarJson.variants.map((v) => v.preset)).toEqual(["sm"]);
    const epochAfter = (
      sqlite
        .prepare("SELECT value_json FROM site_settings WHERE key = 'cache.epoch' LIMIT 1")
        .get() as { value_json?: string } | undefined
    )?.value_json;
    expect(epochAfter).toBeDefined();
    expect(epochAfter).not.toBe(epochBefore);

    // 6. Test compress-batch with IMAGES binding present
    const fakeImages = {
      input() {
        return {
          transform() {
            return {
              async output() {
                return {
                  contentType: () => "image/webp",
                  image: () => new Blob([smBytes]).stream(),
                };
              },
            };
          },
        };
      },
    } as unknown as ImagesBinding;
    const apiWithImages = createApiApp({ plugins: TEST_BUILTIN_PLUGINS });
    const imgBatchRes = await apiWithImages.fetch(
      new Request("https://rin.example/v1/admin/media/compress-batch", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ overwrite: true, assetIds: [uploaded2.id] }),
      }),
      { ...env, IMAGES: fakeImages },
    );
    expect(imgBatchRes.status).toBe(202);
    const imgBatchJson = (await imgBatchRes.json()) as { mode: string; totalAssets: number };
    expect(imgBatchJson.mode).toBe("queue");
    expect(imgBatchJson.totalAssets).toBe(1);
    await drainMockTaskQueue(queue, { ...env, IMAGES: fakeImages } as RinEnv);

    // 7. Deleting asset also removes variant blobs from R2
    const variantKeys = uploaded.variants!.map((v) => v.key);
    for (const k of variantKeys) {
      expect(r2.store.has(k)).toBe(true);
    }
    const delRes = await req(`/v1/admin/media/${uploaded.id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(delRes.status).toBe(200);
    expect(r2.store.has(uploaded.key)).toBe(false);
    for (const k of variantKeys) {
      expect(r2.store.has(k)).toBe(false);
    }
  });

  test("sniffs real image MIME for legacy .octetstream blobs so browsers preview inline instead of downloading", async () => {
    const { r2, env } = await setupEnv();
    const meta = createPublicMetaApp();

    const pngBytes = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
      0x52, 0xde, 0xad, 0xbe, 0xef,
    ]);
    await r2.bucket.put("uploads/legacy/pic.octetstream", pngBytes, {
      httpMetadata: { contentType: "application/octet-stream" },
    });

    const getRes = await meta.fetch(
      new Request("https://rin.example/blob/uploads/legacy/pic.octetstream"),
      env,
    );
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get("Content-Type")).toBe("image/png");
    expect(getRes.headers.get("Content-Disposition")).toBe("inline");
    expect(getRes.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(new Uint8Array(await getRes.arrayBuffer())).toEqual(pngBytes);

    const headRes = await meta.fetch(
      new Request("https://rin.example/blob/uploads/legacy/pic.octetstream", { method: "HEAD" }),
      env,
    );
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get("Content-Type")).toBe("image/png");
    expect(headRes.headers.get("Content-Disposition")).toBe("inline");

    // Non-image binary blobs remain application/octet-stream
    await r2.bucket.put("uploads/legacy/data.bin", new Uint8Array([0x00, 0x01, 0x02, 0x03]), {
      httpMetadata: { contentType: "application/octet-stream" },
    });
    const binRes = await meta.fetch(
      new Request("https://rin.example/blob/uploads/legacy/data.bin"),
      env,
    );
    expect(binRes.status).toBe(200);
    expect(binRes.headers.get("Content-Type")).toBe("application/octet-stream");
  });

  test("rejects spoofed or oversized public friend avatars and invalid variant uploads", async () => {
    const { req, token } = await setupEnv();

    // Turn off Turnstile for direct multipart testing
    await req("/v1/admin/settings", {
      method: "PATCH",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ sections: { turnstile: { enabled: false, siteKey: "" } } }),
    });

    // Spoofed HTML bytes disguised as image/png on public /friends/apply
    const spoofedForm = new FormData();
    spoofedForm.append("name", "Evil");
    spoofedForm.append("siteUrl", "https://evil.example");
    spoofedForm.append("description", "Hi");
    spoofedForm.append(
      "avatarFile",
      new File([new TextEncoder().encode("<script>alert(1)</script>")], "evil.png", {
        type: "image/png",
      }),
    );
    const spoofedRes = await req("/v1/friends/apply", { method: "POST", body: spoofedForm });
    expect(spoofedRes.status).toBe(400);

    // Oversized (> 2MB) public friend avatar
    const bigPng = new Uint8Array(2 * 1024 * 1024 + 10);
    bigPng.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const bigForm = new FormData();
    bigForm.append("name", "Big");
    bigForm.append("siteUrl", "https://big.example");
    bigForm.append("description", "Hi");
    bigForm.append("avatarFile", new File([bigPng], "big.png", { type: "image/png" }));
    const bigRes = await req("/v1/friends/apply", { method: "POST", body: bigForm });
    expect(bigRes.status).toBe(400);

    // Invalid MIME on variant upload
    const badVariantForm = new FormData();
    badVariantForm.append(
      "file",
      new File([new Uint8Array([1, 2, 3, 4])], "ok.png", { type: "image/png" }),
    );
    badVariantForm.append(
      "variant_sm",
      new File([new TextEncoder().encode("<html>bad</html>")], "bad.html", { type: "text/html" }),
    );
    const badVarRes = await req("/v1/admin/media/upload", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: badVariantForm,
    });
    expect(badVarRes.status).toBe(400);
  });

  test("normalizes protocol-less S3 URLs and serves sanitized SVG uploads inline with sandbox CSP", async () => {
    const { req, r2, env, token } = await setupEnv();
    const meta = createPublicMetaApp();
    const { buildSafeBlobHeaders, buildS3Target } = await import("@openrin/server/storage");

    // 1. S3 URL normalization when protocol is omitted
    const target = buildS3Target(
      {
        s3Endpoint: "s3.example.com",
        s3Bucket: "media",
        s3Region: "auto",
        s3AccessHost: "cdn.example.com/",
        s3AccessKeyId: "k",
        s3SecretAccessKey: "s",
        s3ForcePathStyle: true,
        s3Folder: "",
      },
      "uploads/logo.svg",
    );
    expect(target.requestUrl).toBe("https://s3.example.com/media/uploads/logo.svg");
    expect(target.publicUrl).toBe("https://cdn.example.com/uploads/logo.svg");

    // 2. HTML stays downgraded to attachment while SVG is inline + sandboxed
    const htmlHeaders = buildSafeBlobHeaders(new Headers({ "Content-Type": "text/html" }));
    expect(htmlHeaders.get("Content-Type")).toBe("application/octet-stream");
    expect(htmlHeaders.get("Content-Disposition")).toBe("attachment");

    // 3. Admin SVG upload is sanitized and served inline with sandbox CSP
    const dirtySvg =
      '<svg viewBox="0 0 24 24" onload="alert(1)"><script>alert(2)</script><path d="M0 0h24v24H0z"/></svg>';
    const form = new FormData();
    form.append("file", new File([dirtySvg], "logo.svg", { type: "image/svg+xml" }));
    const uploadRes = await req("/v1/admin/media/upload", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: form,
    });
    expect(uploadRes.status).toBe(201);
    const uploaded = ((await uploadRes.json()) as { item: MediaAssetDTO }).item;
    expect(uploaded.mimeType).toBe("image/svg+xml");

    const storedObj = r2.store.get(uploaded.key);
    expect(storedObj).toBeDefined();
    const storedText = new TextDecoder().decode(storedObj!.body);
    expect(storedText).toContain("<svg");
    expect(storedText).not.toContain("<script");
    expect(storedText).not.toContain("onload");

    const serveRes = await meta.fetch(new Request(`https://rin.example${uploaded.url}`), env);
    expect(serveRes.status).toBe(200);
    expect(serveRes.headers.get("Content-Type")).toBe("image/svg+xml");
    expect(serveRes.headers.get("Content-Disposition")).toBe("inline");
    expect(serveRes.headers.get("Content-Security-Policy")).toContain("sandbox");
  });

  test("degrades favicon storage errors to 404 instead of 500", async () => {
    const { req, env, token } = await setupEnv();
    const meta = createPublicMetaApp();

    await req("/v1/admin/settings", {
      method: "PATCH",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ siteFavicon: "/blob/uploads/missing-or-broken.png" }),
    });

    const brokenEnv: RinEnv = {
      ...env,
      MEDIA_BUCKET: {
        async get() {
          throw new Error("R2 unavailable");
        },
      } as unknown as R2Bucket,
    };
    const res = await meta.fetch(new Request("https://rin.example/favicon.ico"), brokenEnv);
    expect(res.status).toBe(404);
    expect(res.headers.get("Cache-Control")).toBe("no-cache");
  });

  test("friends health check skips same-host self-fetch, sends User-Agent, falls back on 501, and chunks D1 updates <= 80", async () => {
    const { env, sqlite } = await setupEnv();
    const { checkAllFriendsHealth } = await import(
      "../../plugins/friends/src/server/friends-health.ts"
    );

    const now = new Date().toISOString();
    const insertStmt = sqlite.prepare(
      "INSERT INTO friends (name, site_url, avatar_url, description, status, sort_order, health_status, created_at, updated_at) VALUES (?, ?, '', '', 'approved', 0, 'unknown', ?, ?)",
    );
    insertStmt.run("Self", "https://rin.example/about", now, now);
    insertStmt.run("Fallback", "https://fallback.example", now, now);
    for (let i = 0; i < 105; i += 1) {
      insertStmt.run(`F${i}`, `https://f${i}.example`, now, now);
    }

    const calls: Array<{ url: string; method: string; ua: string | null }> = [];
    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      const ua = new Headers(init?.headers).get("user-agent");
      calls.push({ url, method, ua });
      if (url.includes("fallback.example") && method === "HEAD") {
        return new Response("Not Implemented", { status: 501 });
      }
      return new Response("ok", { status: 200 });
    }) as unknown as typeof fetch;

    const results = await checkAllFriendsHealth(env.DB, {
      selfHost: "rin.example",
      fetchImpl: mockFetch,
      limit: 120,
    });
    expect(results).toHaveLength(107);
    expect(results[0]?.healthStatus).toBe("healthy");
    expect(calls.some((c) => c.url.includes("rin.example"))).toBe(false);
    expect(calls.some((c) => c.url.includes("fallback.example") && c.method === "GET")).toBe(true);
    expect(calls.every((c) => c.ua?.includes("Rin-FriendHealthCheck"))).toBe(true);
  });

  test("media usage scan protects assets referenced in comments and theme/plugin settings from cleanup-unused", async () => {
    const { req, r2, sqlite, token } = await setupEnv();
    const upload = async (name: string) => {
      const form = new FormData();
      form.append("file", new File([new Uint8Array([1, 2, 3, 4])], name, { type: "image/png" }));
      const res = await req("/v1/admin/media/upload", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: form,
      });
      expect(res.status).toBe(201);
      return ((await res.json()) as { item: MediaAssetDTO }).item;
    };

    const commentAsset = await upload("in-comment.png");
    const themeAsset = await upload("in-theme.png");
    const unusedAsset = await upload("unused.png");

    // Reference in an arbitrary theme/plugin site_settings key
    sqlite
      .prepare(
        "INSERT OR REPLACE INTO site_settings (key, value_json, is_public, updated_at) VALUES ('theme.settings.custom', ?, 1, ?)",
      )
      .run(JSON.stringify({ banner: themeAsset.url }), new Date().toISOString());

    // Reference in a comment
    const entryRes = await req("/v1/admin/entries", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        slug: "media-comment-post",
        type: "post",
        status: "published",
        translations: [{ locale: "zh-CN", title: "Post", contentMd: "Hello" }],
      }),
    });
    const { id: entryId } = (await entryRes.json()) as { id: number };
    await req("/v1/comments", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ entryId, content: `Check ![img](${commentAsset.url})` }),
    });

    const cleanupRes = await req("/v1/admin/media/cleanup-unused", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(cleanupRes.status).toBe(200);
    const cleanup = (await cleanupRes.json()) as { deletedIds: number[] };
    expect(cleanup.deletedIds).toEqual([unusedAsset.id]);
    expect(r2.store.has(commentAsset.key)).toBe(true);
    expect(r2.store.has(themeAsset.key)).toBe(true);
    expect(r2.store.has(unusedAsset.key)).toBe(false);
  });

  test("cleanup-unused rejects concurrent active compress job with 409 and proceeds when job is stale or completed", async () => {
    const { req, token, sqlite, r2 } = await setupEnv();

    const upload = async (name: string) => {
      const form = new FormData();
      form.append(
        "file",
        new File([new Uint8Array([137, 80, 78, 71, 1, 2, 3])], name, { type: "image/png" }),
      );
      const res = await req("/v1/admin/media/upload", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: form,
      });
      expect(res.status).toBe(201);
      return ((await res.json()) as { item: MediaAssetDTO }).item;
    };

    const unusedAsset = await upload("unused-conflict.png");

    const nowIso = new Date().toISOString();
    sqlite
      .prepare(
        "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES ('media.compress_job', ?, 0, ?) " +
          "ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
      )
      .run(
        JSON.stringify({
          id: "job-active",
          mode: "async",
          status: "running",
          total: 2,
          completed: 0,
          skipped: 0,
          failed: 0,
          generatedVariants: 0,
          savedBytes: 0,
          startedAt: nowIso,
          updatedAt: nowIso,
          finishedAt: null,
        }),
        nowIso,
      );

    const conflictRes = await req("/v1/admin/media/cleanup-unused", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(conflictRes.status).toBe(409);
    const conflictJson = (await conflictRes.json()) as {
      error: { code: string; messageKey?: string };
    };
    expect(conflictJson.error.code).toBe("CONFLICT");
    expect(conflictJson.error.messageKey).toBe("media.compressInProgress");
    expect(r2.store.has(unusedAsset.key)).toBe(true);

    // Stale (>10 minutes) running job no longer blocks cleanup-unused
    const staleIso = new Date(Date.now() - 15 * 60 * 1000).toISOString();
    sqlite
      .prepare(
        "UPDATE site_settings SET value_json = ?, updated_at = ? WHERE key = 'media.compress_job'",
      )
      .run(
        JSON.stringify({
          id: "job-stale",
          mode: "async",
          status: "running",
          total: 2,
          completed: 0,
          skipped: 0,
          failed: 0,
          generatedVariants: 0,
          savedBytes: 0,
          startedAt: staleIso,
          updatedAt: staleIso,
          finishedAt: null,
        }),
        staleIso,
      );

    const staleCleanupRes = await req("/v1/admin/media/cleanup-unused", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(staleCleanupRes.status).toBe(200);
    const staleCleanup = (await staleCleanupRes.json()) as { deletedIds: number[] };
    expect(staleCleanup.deletedIds).toEqual([unusedAsset.id]);
    expect(r2.store.has(unusedAsset.key)).toBe(false);

    // Completed job also allows cleanup-unused
    const unused2 = await upload("unused-after-complete.png");
    sqlite
      .prepare(
        "UPDATE site_settings SET value_json = ?, updated_at = ? WHERE key = 'media.compress_job'",
      )
      .run(
        JSON.stringify({
          id: "job-done",
          mode: "async",
          status: "completed",
          total: 1,
          completed: 1,
          skipped: 0,
          failed: 0,
          generatedVariants: 1,
          savedBytes: 10,
          startedAt: nowIso,
          updatedAt: nowIso,
          finishedAt: nowIso,
        }),
        nowIso,
      );

    const doneCleanupRes = await req("/v1/admin/media/cleanup-unused", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(doneCleanupRes.status).toBe(200);
    const doneCleanup = (await doneCleanupRes.json()) as { deletedIds: number[] };
    expect(doneCleanup.deletedIds).toEqual([unused2.id]);
  });

  test("storeMediaVariants skips missing assets and cleans up R2 blobs if parent asset is deleted mid-upload", async () => {
    const { req, token, sqlite, r2, env } = await setupEnv();
    const { storeMediaVariants } = await import("../../plugins/media/src/lib/media-compress.ts");
    const db = createSqliteD1Mock(sqlite);

    // 1. Missing asset skips R2 upload completely
    const missingResult = await storeMediaVariants(
      env,
      db,
      { id: 999999, key: "uploads/missing.png", storage_backend: "r2" },
      [
        {
          preset: "sm",
          width: 320,
          height: 180,
          bytes: new Uint8Array([1, 2, 3, 4]),
          mimeType: "image/webp",
        },
      ],
    );
    expect(missingResult).toEqual([]);
    expect(r2.store.size).toBe(0);

    // 2. Asset deleted mid-upload (during R2 put) triggers FK failure -> cleans up freshly uploaded R2 variant
    const form = new FormData();
    form.append(
      "file",
      new File([new Uint8Array([137, 80, 78, 71, 1, 2, 3])], "race.png", { type: "image/png" }),
    );
    const uploadRes = await req("/v1/admin/media/upload", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: form,
    });
    expect(uploadRes.status).toBe(201);
    const asset = ((await uploadRes.json()) as { item: MediaAssetDTO }).item;

    const r2PutSpy = r2.bucket.put.bind(r2.bucket);
    const raceEnv: RinEnv = {
      ...env,
      MEDIA_BUCKET: {
        ...r2.bucket,
        async put(
          key: string,
          value: ArrayBuffer | Uint8Array | string,
          opts?: { httpMetadata?: { contentType?: string } },
        ) {
          const putRes = await r2PutSpy(key, value, opts);
          sqlite.prepare("DELETE FROM media_assets WHERE id = ?").run(asset.id);
          return putRes;
        },
      } as unknown as R2Bucket,
    };

    const raceResult = await storeMediaVariants(
      raceEnv,
      db,
      { id: asset.id, key: asset.key, storage_backend: "r2" },
      [
        {
          preset: "sm",
          width: 320,
          height: 180,
          bytes: new Uint8Array([1, 2, 3, 4]),
          mimeType: "image/webp",
        },
      ],
    );
    expect(raceResult).toEqual([]);
    const remainingKeys = [...r2.store.keys()].filter(
      (k) => k.includes(asset.key.replace(/^uploads\//, "")) || k.includes("_variants/"),
    );
    expect(remainingKeys).toEqual([asset.key]);
  });

  test("compressAssetWithImagesBinding skips cleanly without orphan R2 variants when asset is deleted during transform", async () => {
    const { req, token, sqlite, r2, env } = await setupEnv();
    const { compressAssetWithImagesBinding } = await import(
      "../../plugins/media/src/lib/media-compress.ts"
    );
    const db = createSqliteD1Mock(sqlite);

    const form = new FormData();
    form.append(
      "file",
      new File([new Uint8Array(2048).fill(7)], "transform-race.png", { type: "image/png" }),
    );
    const uploadRes = await req("/v1/admin/media/upload", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: form,
    });
    expect(uploadRes.status).toBe(201);
    const asset = ((await uploadRes.json()) as { item: MediaAssetDTO }).item;
    sqlite.prepare("UPDATE media_assets SET width = 1200, height = 800 WHERE id = ?").run(asset.id);

    const raceImages = {
      input() {
        return {
          transform() {
            return {
              async output() {
                sqlite.prepare("DELETE FROM media_assets WHERE id = ?").run(asset.id);
                const smallBytes = new Uint8Array(128).fill(9);
                return {
                  contentType: () => "image/webp",
                  image: () => new Blob([smallBytes]).stream(),
                };
              },
            };
          },
        };
      },
    } as unknown as ImagesBinding;

    const result = await compressAssetWithImagesBinding(
      { ...env, IMAGES: raceImages },
      db,
      asset.id,
    );
    expect(result).toEqual({
      ok: true,
      skipped: true,
      generatedVariants: 0,
      savedBytes: 0,
    });
    expect([...r2.store.keys()].filter((k) => k.startsWith("_variants/"))).toEqual([]);
  });

  test("localizes external friend avatars into R2 media library, skips local/unsafe URLs, and supports editing friend fields", async () => {
    const { sqlite, r2, req, token } = await setupEnv();

    const createExternal = await req("/v1/admin/friends", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "External Friend",
        description: "Old desc",
        siteUrl: "https://friend-a.example",
        avatarUrl: "https://cdn.friend-a.example/avatar.png",
        status: "pending",
      }),
    });
    expect(createExternal.status).toBe(201);
    const friendA = ((await createExternal.json()) as { friend: FriendDTO }).friend;

    const createLocal = await req("/v1/admin/friends", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "Local Friend",
        description: "Already hosted",
        siteUrl: "https://friend-b.example",
        avatarUrl: "/blob/uploads/2026/01/existing.png",
        status: "approved",
      }),
    });
    expect(createLocal.status).toBe(201);
    const friendB = ((await createLocal.json()) as { friend: FriendDTO }).friend;

    const createUnsafe = await req("/v1/admin/friends", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "Loopback Friend",
        description: "Unsafe",
        siteUrl: "https://friend-c.example",
        avatarUrl: "http://127.0.0.1:8080/avatar.png",
        status: "pending",
      }),
    });
    expect(createUnsafe.status).toBe(201);
    const friendC = ((await createUnsafe.json()) as { friend: FriendDTO }).friend;

    // Edit friend application fields via PATCH
    const patchRes = await req(`/v1/admin/friends/${friendA.id}`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "Updated Friend A",
        description: "Fixed typo",
        rssUrl: "https://friend-a.example/rss.xml",
        status: "approved",
      }),
    });
    expect(patchRes.status).toBe(200);
    const patched = ((await patchRes.json()) as { friend: FriendDTO }).friend;
    expect(patched.name).toBe("Updated Friend A");
    expect(patched.description).toBe("Fixed typo");
    expect(patched.rssUrl).toBe("https://friend-a.example/rss.xml");
    expect(patched.status).toBe("approved");

    // Localize avatars via POST /v1/admin/friends/localize-avatars
    const pngBytes = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
      0x52,
    ]);
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "https://cdn.friend-a.example/avatar.png") {
        return new Response(pngBytes, {
          status: 200,
          headers: { "Content-Type": "image/png" },
        });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    try {
      const localizeRes = await req("/v1/admin/friends/localize-avatars", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ ids: [friendA.id, friendB.id, friendC.id] }),
      });
      expect(localizeRes.status).toBe(200);
      const body = (await localizeRes.json()) as {
        ok: boolean;
        localizedCount: number;
        skippedCount: number;
        failedCount: number;
        results: Array<{ id: number; status: string; avatarUrl?: string; reason?: string }>;
      };
      expect(body.ok).toBe(true);
      expect(body.localizedCount).toBe(1);
      expect(body.skippedCount).toBe(1);
      expect(body.failedCount).toBe(1);

      const resA = body.results.find((r) => r.id === friendA.id);
      expect(resA?.status).toBe("localized");
      expect(resA?.avatarUrl).toMatch(/^\/blob\/uploads\//);

      const resB = body.results.find((r) => r.id === friendB.id);
      expect(resB?.status).toBe("skipped");

      const resC = body.results.find((r) => r.id === friendC.id);
      expect(resC?.status).toBe("failed");

      // Verify friend row & media_assets row in DB & R2
      const updatedRow = sqlite
        .prepare("SELECT avatar_url FROM friends WHERE id = ?")
        .get(friendA.id) as { avatar_url: string };
      expect(updatedRow.avatar_url).toBe(resA!.avatarUrl!);
      const assetRow = sqlite
        .prepare("SELECT key, url, mime_type FROM media_assets WHERE url = ?")
        .get(resA!.avatarUrl!) as { key: string; url: string; mime_type: string } | null;
      expect(assetRow).not.toBeNull();
      expect(assetRow?.mime_type).toBe("image/png");
      expect(r2.store.has(assetRow!.key)).toBe(true);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
