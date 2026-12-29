import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { AuthTokenResponse } from "@openrin/contracts";
import { translateServerError } from "@openrin/i18n";
import { createApiApp, type RinEnv } from "@openrin/server";
import { registerBlogI18n } from "../../../../packages/blog-core/src/i18n/index.ts";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import { TEST_BUILTIN_PLUGINS } from "../../../../tests/server/test-plugins.ts";
import { MAX_SVG_UPLOAD_BYTES, MAX_UPLOAD_BYTES } from "../lib/media-constants.ts";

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

async function setupMediaEnv() {
  const sqlite = new Database(":memory:");
  for (const file of [
    "../../../../migrations/0000_init.sql",
    "../../../../migrations/0001_moment_translations.sql",
    "../../../../migrations/0002_entry_translation_order.sql",
    "../../../../migrations/0005_media_variants.sql",
  ]) {
    sqlite.exec(readFileSync(resolve(import.meta.dir, file), "utf8"));
  }

  const { bucket, store } = createMockR2();
  const env: RinEnv = {
    DB: createSqliteD1Mock(sqlite),
    MEDIA_BUCKET: bucket,
    JWT_SECRET: "media-limit-test-secret",
  };
  const api = createApiApp({ plugins: TEST_BUILTIN_PLUGINS });
  const req = (path: string, init?: RequestInit) =>
    api.fetch(new Request(`https://rin.example${path}`, init), env);

  const setup = (await (
    await req("/v1/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        siteName: "Media Test",
        defaultLocale: "en",
        username: "admin",
        password: "password123",
        mode: "token",
      }),
    })
  ).json()) as AuthTokenResponse;

  return { req, adminToken: setup.accessToken!, r2Store: store };
}

describe("media upload size limit (#359)", () => {
  test("MAX_UPLOAD_BYTES is 20 MB and error messages reflect 20 MB across locales", () => {
    expect(MAX_UPLOAD_BYTES).toBe(20 * 1024 * 1024);
    expect(MAX_SVG_UPLOAD_BYTES).toBe(512 * 1024);

    registerBlogI18n();
    for (const locale of ["en", "zh-CN", "zh-TW", "ja"] as const) {
      expect(translateServerError(locale, "media.fileSizeRange")).toContain("20 MB");
    }
  });

  test("presign allows 15 MB raster images and rejects >20 MB uploads with media.fileSizeRange", async () => {
    const { req, adminToken } = await setupMediaEnv();
    const headers = {
      Authorization: `Bearer ${adminToken}`,
      "Content-Type": "application/json",
    };

    const allow15Mb = await req("/v1/admin/media/presign", {
      method: "POST",
      headers,
      body: JSON.stringify({
        filename: "large-photo.jpg",
        contentType: "image/jpeg",
        sizeBytes: 15 * 1024 * 1024,
      }),
    });
    expect(allow15Mb.status).toBe(200);

    const allow20Mb = await req("/v1/admin/media/presign", {
      method: "POST",
      headers,
      body: JSON.stringify({
        filename: "exact-limit.png",
        contentType: "image/png",
        sizeBytes: 20 * 1024 * 1024,
      }),
    });
    expect(allow20Mb.status).toBe(200);

    const rejectOver20Mb = await req("/v1/admin/media/presign", {
      method: "POST",
      headers,
      body: JSON.stringify({
        filename: "too-large.png",
        contentType: "image/png",
        sizeBytes: 20 * 1024 * 1024 + 1,
      }),
    });
    expect(rejectOver20Mb.status).toBe(400);
    const errBody = (await rejectOver20Mb.json()) as { error?: { message?: string } };
    expect(errBody.error?.message).toContain("20 MB");

    const rejectOversizedSvg = await req("/v1/admin/media/presign", {
      method: "POST",
      headers,
      body: JSON.stringify({
        filename: "large.svg",
        contentType: "image/svg+xml",
        sizeBytes: 600 * 1024,
      }),
    });
    expect(rejectOversizedSvg.status).toBe(400);
  });

  test("direct multipart upload allows 15 MB image and rejects >20 MB image", async () => {
    const { req, adminToken } = await setupMediaEnv();

    const makePngBytes = (size: number) => {
      const bytes = new Uint8Array(size);
      bytes.set([137, 80, 78, 71, 13, 10, 26, 10], 0);
      return bytes;
    };

    const form15Mb = new FormData();
    form15Mb.append(
      "file",
      new File([makePngBytes(15 * 1024 * 1024)], "15mb.png", { type: "image/png" }),
    );
    const res15Mb = await req("/v1/admin/media/upload", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
      body: form15Mb,
    });
    expect(res15Mb.status).toBe(201);

    const formOver20Mb = new FormData();
    formOver20Mb.append(
      "file",
      new File([makePngBytes(20 * 1024 * 1024 + 1)], "21mb.png", { type: "image/png" }),
    );
    const resOver20Mb = await req("/v1/admin/media/upload", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
      body: formOver20Mb,
    });
    expect(resOver20Mb.status).toBe(400);
  });

  test("SVG upload preserves styles, gradients, and animations while stripping script and onload", async () => {
    const { req, adminToken, r2Store } = await setupMediaEnv();
    const rawSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" onload="alert(1)">
      <defs>
        <linearGradient id="g" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stop-color="#ff5500" />
          <stop offset="100%" stop-color="#00aaff" />
        </linearGradient>
      </defs>
      <style>
        .bg { fill: url(#g); }
        @keyframes pulse { 0% { opacity: 0.5; } 100% { opacity: 1; } }
      </style>
      <rect class="bg" width="64" height="64" rx="12" />
      <circle cx="32" cy="32" r="10" fill="#fff">
        <animateTransform attributeName="transform" type="rotate" from="0 32 32" to="360 32 32" dur="2s" repeatCount="indefinite" />
      </circle>
      <script>alert('xss')</script>
    </svg>`;

    const form = new FormData();
    form.append("file", new File([rawSvg], "icon.svg", { type: "image/svg+xml" }));
    const res = await req("/v1/admin/media/upload", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
      body: form,
    });
    expect(res.status).toBe(201);
    const created = (await res.json()) as { item: { key: string } };
    const storedBytes = r2Store.get(created.item.key);
    expect(storedBytes).toBeDefined();
    const storedSvg = new TextDecoder().decode(storedBytes!);

    expect(storedSvg).toContain("<style>");
    expect(storedSvg).toContain("@keyframes pulse");
    expect(storedSvg).toContain("<linearGradient");
    expect(storedSvg).toContain("<animateTransform");
    expect(storedSvg).toContain('stop-color="#ff5500"');
    expect(storedSvg).not.toContain("<script");
    expect(storedSvg).not.toContain("onload");
  });

  test("small base64 upload stores exact decoded bytes without 8 KiB slab leakage", async () => {
    const { req, adminToken, r2Store } = await setupMediaEnv();
    // Minimal 1x1 PNG (68 bytes), well below the 4 KiB Buffer pool slab threshold.
    const tinyPng = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=",
      "base64",
    );
    expect(tinyPng.byteLength).toBeLessThan(4096);

    const res = await req("/v1/admin/media/upload", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        filename: "tiny.png",
        mimeType: "image/png",
        dataBase64: tinyPng.toString("base64"),
      }),
    });
    expect(res.status).toBe(201);
    const created = (await res.json()) as { item: { key: string; sizeBytes: number } };
    const storedBytes = r2Store.get(created.item.key);
    expect(storedBytes).toBeDefined();
    expect(created.item.sizeBytes).toBe(tinyPng.byteLength);
    expect(storedBytes!.byteLength).toBe(tinyPng.byteLength);
    expect(Buffer.from(storedBytes!).equals(tinyPng)).toBe(true);
  });
});
