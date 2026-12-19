import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { AuthTokenResponse, MediaAssetDTO } from "@openrin/contracts";
import { createApiApp, type RinEnv } from "@openrin/server";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import { TEST_BUILTIN_PLUGINS } from "../../../../tests/server/test-plugins.ts";
import { cleanupUnreferencedMediaAssets } from "../lib/media-batch-delete.ts";
import { listMediaWithReferenceCountsAndS3 } from "../lib/media-listing.ts";
import {
  extractMediaKeysFromSettingJson,
  queryLiveLightweightMediaRefs,
} from "../lib/media-live-refs.ts";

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
    JWT_SECRET: "media-live-branding-refs-test-secret",
  };
  const api = createApiApp({ plugins: TEST_BUILTIN_PLUGINS });
  const req = (path: string, init?: RequestInit) =>
    api.fetch(new Request(`https://rin.example${path}`, init), env);

  const setup = (await (
    await req("/v1/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        siteName: "Media Live Branding Test",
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

  const uploadSvg = async (name: string) => {
    const svgBytes = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><circle cx="16" cy="16" r="14" fill="#3366ff"/></svg>`;
    const form = new FormData();
    form.append("file", new File([svgBytes], name, { type: "image/svg+xml" }));
    const res = await req("/v1/admin/media/upload", {
      method: "POST",
      headers: { Authorization: `Bearer ${setup.accessToken!}` },
      body: form,
    });
    expect(res.status).toBe(201);
    return ((await res.json()) as { item: MediaAssetDTO }).item;
  };

  return { sqlite, d1, env, req, headers, uploadSvg, r2Store: store };
}

describe("media live site branding, user, and friend references", () => {
  test("extractMediaKeysFromSettingJson parses quoted URLs, variant objects/arrays, and raw fallback", () => {
    const extlessQuoted = extractMediaKeysFromSettingJson(
      JSON.stringify("https://cdn.example.com/avatar/abc123?v=2"),
    );
    expect(extlessQuoted).toContain("https://cdn.example.com/avatar/abc123?v=2");
    expect(extlessQuoted).toContain("https://cdn.example.com/avatar/abc123");
    expect(extlessQuoted).toContain("avatar/abc123");

    const variantMap = extractMediaKeysFromSettingJson(
      JSON.stringify({
        "32": { url: "/blob/uploads/fav-32.png", key: "favicons/32" },
        "180": { url: "https://cdn.example.com/icon/180", key: "favicons/180.png" },
      }),
    );
    expect(variantMap).toContain("/blob/uploads/fav-32.png");
    expect(variantMap).toContain("uploads/fav-32.png");
    expect(variantMap).toContain("favicons/32");
    expect(variantMap).toContain("/blob/favicons/32");
    expect(variantMap).toContain("https://cdn.example.com/icon/180");
    expect(variantMap).toContain("favicons/180.png");

    const variantArr = extractMediaKeysFromSettingJson(
      JSON.stringify([{ url: "/blob/uploads/av-1x.webp", key: "uploads/av-1x.webp" }]),
    );
    expect(variantArr).toContain("/blob/uploads/av-1x.webp");
    expect(variantArr).toContain("uploads/av-1x.webp");

    const rawFallback = extractMediaKeysFromSettingJson("not-json /blob/uploads/legacy.png");
    expect(rawFallback).toContain("/blob/uploads/legacy.png");
    expect(rawFallback).toContain("uploads/legacy.png");
  });

  test("ignores stale snapshot rows when refs_indexed=true and reflects live branding/variant/user replacements", async () => {
    const { sqlite, req, headers, uploadSvg } = await setupEnv();
    const now = new Date().toISOString();
    sqlite
      .prepare(
        "INSERT OR REPLACE INTO site_settings (key, value_json, is_public, updated_at) VALUES ('media.refs_indexed', 'true', 0, ?)",
      )
      .run(now);

    const oldAvatar = await uploadSvg("old-avatar.svg");
    const newAvatar = await uploadSvg("new-avatar.svg");
    const newAvatarVariant = await uploadSvg("new-avatar-2x.svg");
    const oldFavicon = await uploadSvg("old-favicon.svg");
    const newFavicon = await uploadSvg("new-favicon.svg");
    const newFaviconVariant = await uploadSvg("new-favicon-32.svg");
    const oldUserAvatar = await uploadSvg("old-user-avatar.svg");
    const newUserAvatar = await uploadSvg("new-user-avatar.svg");
    const entryAsset = await uploadSvg("entry-cover.svg");

    const upsertSetting = sqlite.prepare(
      "INSERT OR REPLACE INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 1, ?)",
    );
    upsertSetting.run("site.avatar", JSON.stringify(newAvatar.url), now);
    upsertSetting.run(
      "site.avatar_variants",
      JSON.stringify({ "2x": { url: newAvatarVariant.url, key: newAvatarVariant.key } }),
      now,
    );
    upsertSetting.run("site.favicon", JSON.stringify(newFavicon.url), now);
    upsertSetting.run(
      "site.favicon_variants",
      JSON.stringify({ "32": { url: newFaviconVariant.url, key: newFaviconVariant.key } }),
      now,
    );
    sqlite.prepare("UPDATE users SET avatar_url = ? WHERE id = 1").run(newUserAvatar.url);

    // Seed stale branding/user rows AND one valid entry row in media_references
    const insertRef = sqlite.prepare(
      "INSERT INTO media_references (media_key, ref_kind, ref_id, ref_label) VALUES (?, ?, ?, ?)",
    );
    insertRef.run(oldAvatar.url, "site_avatar", 0, "site.avatar");
    insertRef.run(oldFavicon.url, "site_favicon", 0, "site.favicon");
    insertRef.run(oldUserAvatar.url, "user_avatar", 1, "admin");
    insertRef.run(entryAsset.url, "entry", 1, "Hello World");

    const listRes = await req("/v1/admin/media", { headers });
    expect(listRes.status).toBe(200);
    const { items } = (await listRes.json()) as { items: MediaAssetDTO[] };
    const byId = new Map(items.map((item) => [item.id, item]));

    // Replaced old assets must immediately appear unused
    for (const oldAsset of [oldAvatar, oldFavicon, oldUserAvatar]) {
      const dto = byId.get(oldAsset.id);
      expect(dto).toBeDefined();
      expect(dto!.referenceCount).toBe(0);
      expect(dto!.references).toEqual([]);
      expect(dto!.categories).toEqual([]);
    }

    // Active live assets must be tagged properly
    expect(byId.get(newAvatar.id)!.references).toEqual([
      { kind: "site_avatar", label: "site.avatar" },
    ]);
    expect(byId.get(newAvatar.id)!.categories).toContain("branding");
    expect(byId.get(newAvatarVariant.id)!.references).toEqual([
      { kind: "site_avatar", label: "site.avatar_variants" },
    ]);
    expect(byId.get(newAvatarVariant.id)!.categories).toContain("branding");
    expect(byId.get(newFavicon.id)!.references).toEqual([
      { kind: "site_favicon", label: "site.favicon" },
    ]);
    expect(byId.get(newFavicon.id)!.categories).toContain("branding");
    expect(byId.get(newFaviconVariant.id)!.references).toEqual([
      { kind: "site_favicon", label: "site.favicon_variants" },
    ]);
    expect(byId.get(newFaviconVariant.id)!.categories).toContain("branding");
    expect(byId.get(newUserAvatar.id)!.references).toEqual([
      { kind: "user_avatar", id: 1, label: "admin" },
    ]);
    expect(byId.get(newUserAvatar.id)!.categories).toContain("branding");

    // Indexed entry reference continues to be returned
    expect(byId.get(entryAsset.id)!.references).toEqual([
      { kind: "entry", id: 1, label: "Hello World" },
    ]);
  });

  test("cleanupUnreferencedMediaAssets and POST /cleanup-unused protect live branding/user assets and delete replaced old ones", async () => {
    const { sqlite, d1, env, req, headers, uploadSvg, r2Store } = await setupEnv();
    const now = new Date().toISOString();
    sqlite
      .prepare(
        "INSERT OR REPLACE INTO site_settings (key, value_json, is_public, updated_at) VALUES ('media.refs_indexed', 'true', 0, ?)",
      )
      .run(now);

    const oldAvatar = await uploadSvg("old-av.svg");
    const liveAvatar = await uploadSvg("live-av.svg");
    const liveAvatarVariant = await uploadSvg("live-av-2x.svg");
    const oldFavicon = await uploadSvg("old-fav.svg");
    const liveFavicon = await uploadSvg("live-fav.svg");
    const liveFaviconVariant = await uploadSvg("live-fav-32.svg");
    const liveUserAvatar = await uploadSvg("live-user.svg");

    const upsertSetting = sqlite.prepare(
      "INSERT OR REPLACE INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 1, ?)",
    );
    upsertSetting.run("site.avatar", JSON.stringify(liveAvatar.url), now);
    upsertSetting.run("site.avatar_variants", JSON.stringify({ sm: liveAvatarVariant.url }), now);
    upsertSetting.run("site.favicon", JSON.stringify(liveFavicon.url), now);
    upsertSetting.run(
      "site.favicon_variants",
      JSON.stringify([{ url: liveFaviconVariant.url, key: liveFaviconVariant.key }]),
      now,
    );
    sqlite.prepare("UPDATE users SET avatar_url = ? WHERE id = 1").run(liveUserAvatar.url);

    // Seed stale media_references for old replaced assets only (none for live ones)
    const insertRef = sqlite.prepare(
      "INSERT INTO media_references (media_key, ref_kind, ref_id, ref_label) VALUES (?, ?, ?, ?)",
    );
    insertRef.run(oldAvatar.url, "site_avatar", 0, "site.avatar");
    insertRef.run(oldFavicon.url, "site_favicon", 0, "site.favicon");

    // Direct helper deletes replaced oldAvatar and keeps all live assets
    const directRes = await cleanupUnreferencedMediaAssets(d1, env, [
      oldAvatar.id,
      liveAvatar.id,
      liveAvatarVariant.id,
      liveFavicon.id,
      liveFaviconVariant.id,
      liveUserAvatar.id,
    ]);
    expect(directRes.deletedIds).toEqual([oldAvatar.id]);
    expect(r2Store.has(oldAvatar.key)).toBe(false);
    for (const kept of [
      liveAvatar,
      liveAvatarVariant,
      liveFavicon,
      liveFaviconVariant,
      liveUserAvatar,
    ]) {
      expect(r2Store.has(kept.key)).toBe(true);
    }

    // Route POST /v1/admin/media/cleanup-unused deletes replaced oldFavicon and keeps all live assets
    const routeRes = await req("/v1/admin/media/cleanup-unused", {
      method: "POST",
      headers,
    });
    expect(routeRes.status).toBe(200);
    const routeBody = (await routeRes.json()) as { deletedIds: number[] };
    expect(routeBody.deletedIds).toEqual([oldFavicon.id]);
    expect(r2Store.has(oldFavicon.key)).toBe(false);
    for (const kept of [
      liveAvatar,
      liveAvatarVariant,
      liveFavicon,
      liveFaviconVariant,
      liveUserAvatar,
    ]) {
      expect(r2Store.has(kept.key)).toBe(true);
    }
  });

  test("handles missing friends table gracefully across live ref helpers and listing", async () => {
    const { sqlite, d1, uploadSvg } = await setupEnv();
    const now = new Date().toISOString();
    sqlite.exec("DROP TABLE friends;");
    sqlite
      .prepare(
        "INSERT OR REPLACE INTO site_settings (key, value_json, is_public, updated_at) VALUES ('media.refs_indexed', 'true', 0, ?)",
      )
      .run(now);

    const avatar = await uploadSvg("no-friends-avatar.svg");
    sqlite
      .prepare(
        "INSERT OR REPLACE INTO site_settings (key, value_json, is_public, updated_at) VALUES ('site.avatar', ?, 1, ?)",
      )
      .run(JSON.stringify(avatar.url), now);

    const liveRefs = await queryLiveLightweightMediaRefs(d1);
    expect(liveRefs.some((r) => r.kind === "site_avatar" && r.mediaKey === avatar.url)).toBe(true);

    const listed = await listMediaWithReferenceCountsAndS3(d1);
    const dto = listed.items.find((i) => i.id === avatar.id);
    expect(dto?.referenceCount).toBe(1);
    expect(dto?.references).toEqual([{ kind: "site_avatar", label: "site.avatar" }]);
  });
});
