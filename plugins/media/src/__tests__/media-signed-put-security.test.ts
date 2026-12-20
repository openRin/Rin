import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { AuthTokenResponse } from "@openrin/contracts";
import { createApiApp, type RinEnv } from "@openrin/server";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import { TEST_BUILTIN_PLUGINS } from "../../../../tests/server/test-plugins.ts";
import { MAX_SVG_UPLOAD_BYTES, MAX_UPLOAD_BYTES } from "../lib/media-constants.ts";
import { type SignedPutPayload, signMediaToken } from "../server/routes-signed-token.ts";

const TEST_SECRET = "media-signed-put-security-secret";
const PNG_MAGIC = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5, 6, 7, 8,
]);
const JPEG_MAGIC = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
]);
const GIF_MAGIC = new TextEncoder().encode("GIF89a\x01\x00\x01\x00\x80\x00\x00\x00\x00\x00");
const WEBP_MAGIC = new TextEncoder().encode("RIFF\x24\x00\x00\x00WEBPVP8 ");

function createMockR2() {
  const store = new Map<string, Uint8Array>();
  const bucket = {
    async put(key: string, value: ArrayBuffer | Uint8Array | ReadableStream<Uint8Array>) {
      if (value instanceof Uint8Array) {
        store.set(key, value);
      } else if (value instanceof ArrayBuffer) {
        store.set(key, new Uint8Array(value));
      } else {
        store.set(key, new Uint8Array(await new Response(value).arrayBuffer()));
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

  const { bucket, store } = createMockR2();
  const env: RinEnv = {
    DB: createSqliteD1Mock(sqlite),
    MEDIA_BUCKET: bucket,
    JWT_SECRET: TEST_SECRET,
  };
  const api = createApiApp({ plugins: TEST_BUILTIN_PLUGINS });
  const req = (path: string, init?: RequestInit) =>
    api.fetch(new Request(`https://rin.example${path}`, init), env);

  const setup = (await (
    await req("/v1/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        siteName: "Signed Put Security Test",
        defaultLocale: "en",
        username: "admin",
        password: "password123",
        mode: "token",
      }),
    })
  ).json()) as AuthTokenResponse;

  return { req, adminToken: setup.accessToken!, r2Store: store };
}

async function presignUpload(
  req: (path: string, init?: RequestInit) => Promise<Response>,
  adminToken: string,
  contentType: string,
  sizeBytes: number,
) {
  const res = await req("/v1/admin/media/presign", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${adminToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      filename: "upload",
      contentType,
      sizeBytes,
    }),
  });
  expect(res.status).toBe(200);
  const body = (await res.json()) as {
    uploadUrl: string;
    key: string;
    headers: Record<string, string>;
  };
  return {
    uploadPath: new URL(body.uploadUrl, "https://rin.example").pathname.replace(/^\/api/, ""),
    key: body.key,
    headers: body.headers,
  };
}

function makeTrackedStream(chunks: Uint8Array[]) {
  let index = 0;
  let pulledCount = 0;
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    pull(ctrl) {
      if (index >= chunks.length) {
        ctrl.close();
        return;
      }
      pulledCount += 1;
      ctrl.enqueue(chunks[index++]!);
    },
    cancel() {
      cancelled = true;
    },
  });
  return {
    stream,
    getPulledCount: () => pulledCount,
    wasCancelled: () => cancelled,
  };
}

describe("signed-put maxBytes stream enforcement & MIME sniffing", () => {
  test("rejects non-SVG chunked stream (missing Content-Length) exceeding maxBytes with 413 and aborts early", async () => {
    const { req, adminToken, r2Store } = await setupEnv();
    const { uploadPath, headers } = await presignUpload(req, adminToken, "image/png", 1024);

    // 25 x 1 MiB chunks (> MAX_UPLOAD_BYTES = 20 MiB); stream has no Content-Length header.
    const oneMiB = new Uint8Array(1024 * 1024);
    const firstChunk = new Uint8Array(1024 * 1024);
    firstChunk.set(PNG_MAGIC, 0);
    const chunks = [firstChunk, ...Array.from({ length: 24 }, () => oneMiB)];
    const tracked = makeTrackedStream(chunks);

    const res = await req(uploadPath, {
      method: "PUT",
      headers,
      body: tracked.stream,
    });

    expect(res.status).toBe(413);
    expect(r2Store.size).toBe(0);
    expect(tracked.wasCancelled()).toBe(true);
    // Should abort right after crossing 20 MiB without pulling the remaining tail chunks.
    expect(tracked.getPulledCount()).toBeLessThan(chunks.length);
  });

  test("rejects non-SVG upload with spoofed small Content-Length header when streamed bytes exceed maxBytes", async () => {
    const { req, r2Store } = await setupEnv();
    const token = await signMediaToken<SignedPutPayload>(
      {
        kind: "put",
        key: "uploads/test/spoofed-len.png",
        contentType: "image/png",
        maxBytes: 1024,
        isSvg: false,
        exp: Math.floor(Date.now() / 1000) + 600,
      },
      TEST_SECRET,
    );

    const chunkA = new Uint8Array(600);
    chunkA.set(PNG_MAGIC, 0);
    const chunks = [
      chunkA,
      new Uint8Array(600),
      new Uint8Array(600),
      new Uint8Array(600),
      new Uint8Array(600),
    ];
    const tracked = makeTrackedStream(chunks);

    const res = await req(`/v1/admin/media/signed-put/${token}`, {
      method: "PUT",
      headers: {
        "Content-Type": "image/png",
        "Content-Length": "600",
      },
      body: tracked.stream,
    });

    expect(res.status).toBe(413);
    expect(r2Store.size).toBe(0);
    expect(tracked.wasCancelled()).toBe(true);
    expect(tracked.getPulledCount()).toBeLessThan(chunks.length);
  });

  test("rejects SVG chunked stream (missing Content-Length) exceeding 512 KB with 413 without full buffering", async () => {
    const { req, adminToken, r2Store } = await setupEnv();
    const { uploadPath, headers } = await presignUpload(req, adminToken, "image/svg+xml", 1024);

    const chunkSize = 128 * 1024;
    const svgStart = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg">');
    const padChunk = new Uint8Array(chunkSize).fill(0x20);
    const firstChunk = new Uint8Array(chunkSize).fill(0x20);
    firstChunk.set(svgStart, 0);
    // 8 x 128 KB = 1 MB (> MAX_SVG_UPLOAD_BYTES = 512 KB)
    const chunks = [firstChunk, ...Array.from({ length: 7 }, () => padChunk)];
    const tracked = makeTrackedStream(chunks);

    const res = await req(uploadPath, {
      method: "PUT",
      headers,
      body: tracked.stream,
    });

    expect(res.status).toBe(413);
    expect(r2Store.size).toBe(0);
    expect(tracked.wasCancelled()).toBe(true);
    expect(tracked.getPulledCount()).toBeLessThan(chunks.length);
    expect(MAX_SVG_UPLOAD_BYTES).toBe(512 * 1024);
  });

  test("rejects SVG upload with spoofed small Content-Length header when streamed bytes exceed maxBytes", async () => {
    const { req, adminToken, r2Store } = await setupEnv();
    const { uploadPath } = await presignUpload(req, adminToken, "image/svg+xml", 1024);

    const payload = new Uint8Array(MAX_SVG_UPLOAD_BYTES + 1).fill(0x20);
    const prefix = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    payload.set(prefix, 0);

    const res = await req(uploadPath, {
      method: "PUT",
      headers: {
        "Content-Type": "image/svg+xml",
        "Content-Length": "128",
      },
      body: payload,
    });

    expect(res.status).toBe(413);
    expect(r2Store.size).toBe(0);
  });

  test("rejects MIME-spoofed payloads (HTML, SVG, or mismatched image magic bytes) before writing to storage", async () => {
    const { req, adminToken, r2Store } = await setupEnv();

    // 1. HTML uploaded to image/png token
    const pngTarget = await presignUpload(req, adminToken, "image/png", 128);
    const htmlRes = await req(pngTarget.uploadPath, {
      method: "PUT",
      headers: pngTarget.headers,
      body: new TextEncoder().encode("<html><script>alert(1)</script></html>"),
    });
    expect(htmlRes.status).toBe(400);
    expect(r2Store.size).toBe(0);

    // 2. Unsanitized SVG uploaded to image/png token
    const svgAsPngRes = await req(pngTarget.uploadPath, {
      method: "PUT",
      headers: pngTarget.headers,
      body: new TextEncoder().encode(
        '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
      ),
    });
    expect(svgAsPngRes.status).toBe(400);
    expect(r2Store.size).toBe(0);

    // 3. JPEG magic bytes uploaded to image/png token, split across chunks -> aborts after sniffing
    const spoofChunks = [
      JPEG_MAGIC,
      new Uint8Array(1024),
      new Uint8Array(1024),
      new Uint8Array(1024),
      new Uint8Array(1024),
    ];
    const trackedSpoof = makeTrackedStream(spoofChunks);
    const jpegAsPngRes = await req(pngTarget.uploadPath, {
      method: "PUT",
      headers: pngTarget.headers,
      body: trackedSpoof.stream,
    });
    expect(jpegAsPngRes.status).toBe(400);
    expect(r2Store.size).toBe(0);
    expect(trackedSpoof.wasCancelled()).toBe(true);
    expect(trackedSpoof.getPulledCount()).toBeLessThan(spoofChunks.length);
  });

  test("accepts valid chunked raster images across supported formats and tiny chunks", async () => {
    const { req, adminToken, r2Store } = await setupEnv();

    // PNG split into 3-byte chunks (no Content-Length)
    const pngTarget = await presignUpload(req, adminToken, "image/png", PNG_MAGIC.byteLength);
    const tinyChunks: Uint8Array[] = [];
    for (let i = 0; i < PNG_MAGIC.byteLength; i += 3) {
      tinyChunks.push(PNG_MAGIC.subarray(i, i + 3));
    }
    const pngRes = await req(pngTarget.uploadPath, {
      method: "PUT",
      headers: pngTarget.headers,
      body: makeTrackedStream(tinyChunks).stream,
    });
    expect(pngRes.status).toBe(200);
    expect(r2Store.get(pngTarget.key)).toEqual(PNG_MAGIC);

    // GIF & WebP & JPEG
    for (const [mime, bytes] of [
      ["image/jpeg", JPEG_MAGIC],
      ["image/gif", GIF_MAGIC],
      ["image/webp", WEBP_MAGIC],
    ] as const) {
      const target = await presignUpload(req, adminToken, mime, bytes.byteLength);
      const res = await req(target.uploadPath, {
        method: "PUT",
        headers: target.headers,
        body: bytes,
      });
      expect(res.status).toBe(200);
      expect(r2Store.get(target.key)).toEqual(bytes);
    }
  });

  test("handles non-image signed-put tokens safely without image-magic false rejections while still capping size", async () => {
    const { req, r2Store } = await setupEnv();
    const token = await signMediaToken<SignedPutPayload>(
      {
        kind: "put",
        key: "uploads/test/archive.bin",
        contentType: "application/octet-stream",
        maxBytes: 32,
        isSvg: false,
        exp: Math.floor(Date.now() / 1000) + 600,
      },
      TEST_SECRET,
    );

    const okBytes = new Uint8Array([1, 2, 3, 4, 5]);
    const okRes = await req(`/v1/admin/media/signed-put/${token}`, {
      method: "PUT",
      body: okBytes,
    });
    expect(okRes.status).toBe(200);
    expect(r2Store.get("uploads/test/archive.bin")).toEqual(okBytes);

    const tooBigRes = await req(`/v1/admin/media/signed-put/${token}`, {
      method: "PUT",
      body: new Uint8Array(33),
    });
    expect(tooBigRes.status).toBe(413);
    expect(MAX_UPLOAD_BYTES).toBe(20 * 1024 * 1024);
  });
});
