import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { RinEnv } from "@openrin/server";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import { cleanupUnreferencedMediaAssets } from "../../../media/src/lib/media-batch-delete.ts";
import { storeUploadedImage } from "../../../media/src/lib/media-upload.ts";
import { MEDIA_MIGRATIONS } from "../../../media/src/migrations.ts";
import { compressAvatarBytesWithImages, FRIEND_AVATAR_MAX_DIM } from "../server/avatar-compress.ts";
import { localizeFriendAvatarsByIds } from "../server/friends-avatars.ts";
import { recompressFriendAvatarsByIds } from "../server/friends-recompress.ts";

// Minimal valid PNG magic bytes header + payload
function makeFakePngBytes(size = 200): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(new ArrayBuffer(size));
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  return bytes;
}

// Minimal valid WebP RIFF magic bytes header + payload
function makeFakeWebpBytes(size = 64): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(new ArrayBuffer(size));
  bytes.set([0x52, 0x49, 0x46, 0x46, 0x38, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50], 0);
  return bytes;
}

function makeFakeGifBytes(size = 200): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(new ArrayBuffer(size));
  bytes.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61], 0);
  return bytes;
}

function createMockImagesBinding(opts: {
  inputWidth?: number;
  inputHeight?: number;
  outputBytes?: Uint8Array;
  shouldThrow?: boolean;
  onTransform?: (params: {
    transform: Record<string, unknown>;
    output: Record<string, unknown>;
  }) => void;
}) {
  const outputBytes = opts.outputBytes ?? makeFakeWebpBytes(48);
  return {
    async info() {
      return { width: opts.inputWidth ?? 512, height: opts.inputHeight ?? 256 };
    },
    input() {
      let transformOpts: Record<string, unknown> = {};
      return {
        transform(t: Record<string, unknown>) {
          transformOpts = t;
          return {
            async output(o: Record<string, unknown>) {
              opts.onTransform?.({ transform: transformOpts, output: o });
              if (opts.shouldThrow) throw new Error("images transform failed");
              return {
                image: () => new Response(outputBytes.slice()).body!,
                contentType: () => "image/webp",
              };
            },
          };
        },
      };
    },
  } as unknown as ImagesBinding;
}

function createMockR2Bucket(initial?: Record<string, Uint8Array>) {
  const store = new Map<string, Uint8Array>(Object.entries(initial ?? {}));
  return {
    store,
    bucket: {
      async get(key: string) {
        const data = store.get(key);
        if (!data) return null;
        return {
          async arrayBuffer() {
            return data.slice().buffer;
          },
        };
      },
      async put(key: string, value: ArrayBuffer | Uint8Array) {
        store.set(
          key,
          value instanceof Uint8Array ? value.slice() : new Uint8Array(value.slice(0)),
        );
      },
      async delete(keys: string | string[]) {
        const list = Array.isArray(keys) ? keys : [keys];
        for (const k of list) store.delete(k);
      },
    } as unknown as R2Bucket,
  };
}

function setupDb() {
  const sqlite = new Database(":memory:");
  for (const name of [
    "0000_init.sql",
    "0005_media_variants.sql",
    "0006_plugin_storage.sql",
    "0009_cleanup_static_and_media_refs.sql",
    "0010_friends_rank_key.sql",
  ]) {
    sqlite.exec(readFileSync(resolve(import.meta.dir, `../../../../migrations/${name}`), "utf8"));
  }
  for (const mig of MEDIA_MIGRATIONS) {
    sqlite.exec(mig.sql);
  }
  const d1 = createSqliteD1Mock(sqlite);
  return { sqlite, d1 };
}

describe("compressAvatarBytesWithImages", () => {
  test("skips SVG and ICO even when IMAGES binding is available", async () => {
    let called = false;
    const env = {
      DB: {} as D1Database,
      IMAGES: createMockImagesBinding({
        onTransform: () => {
          called = true;
        },
      }),
    } as unknown as RinEnv;

    const svgBytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    const svgRes = await compressAvatarBytesWithImages(env, svgBytes, "image/svg+xml");
    expect(svgRes.compressed).toBe(false);
    expect(svgRes.mimeType).toBe("image/svg+xml");

    const icoBytes = new Uint8Array([0, 0, 1, 0, 1, 0]);
    const icoRes = await compressAvatarBytesWithImages(env, icoBytes, "image/x-icon");
    expect(icoRes.compressed).toBe(false);
    expect(icoRes.mimeType).toBe("image/x-icon");
    expect(called).toBe(false);
  });

  test("scales oversized raster images to <=128px WebP and preserves animation flag for GIF", async () => {
    let captured: { transform: Record<string, unknown>; output: Record<string, unknown> } | null =
      null;
    const env = {
      DB: {} as D1Database,
      IMAGES: createMockImagesBinding({
        inputWidth: 512,
        inputHeight: 256,
        outputBytes: makeFakeWebpBytes(48),
        onTransform: (params) => {
          captured = params;
        },
      }),
    } as unknown as RinEnv;

    const res = await compressAvatarBytesWithImages(env, makeFakeGifBytes(240), "image/gif");
    expect(res.compressed).toBe(true);
    expect(res.mimeType).toBe("image/webp");
    expect(res.ext).toBe("webp");
    expect(res.width).toBe(FRIEND_AVATAR_MAX_DIM);
    expect(res.height).toBe(64);
    expect(captured).not.toBeNull();
    expect(captured!.transform).toEqual({
      width: FRIEND_AVATAR_MAX_DIM,
      height: FRIEND_AVATAR_MAX_DIM,
      fit: "scale-down",
    });
    expect(captured!.output).toEqual({ format: "image/webp", quality: 82, anim: true });
  });

  test("returns original bytes when already <=128px and output is not smaller, or on error", async () => {
    const smallPng = makeFakePngBytes(64);
    const largerEnv = {
      DB: {} as D1Database,
      IMAGES: createMockImagesBinding({
        inputWidth: 64,
        inputHeight: 64,
        outputBytes: makeFakeWebpBytes(120),
      }),
    } as unknown as RinEnv;
    const notSmaller = await compressAvatarBytesWithImages(largerEnv, smallPng, "image/png");
    expect(notSmaller.compressed).toBe(false);
    expect(notSmaller.bytes).toBe(smallPng);

    const errEnv = {
      DB: {} as D1Database,
      IMAGES: createMockImagesBinding({ shouldThrow: true }),
    } as unknown as RinEnv;
    const fallback = await compressAvatarBytesWithImages(
      errEnv,
      makeFakePngBytes(200),
      "image/png",
    );
    expect(fallback.compressed).toBe(false);
  });
});

describe("localizeFriendAvatarsByIds compression & refs", () => {
  test("compresses downloaded PNG to 128px WebP, sets skipAutoCompress, and syncs media references", async () => {
    const { sqlite, d1 } = setupDb();
    const now = "2026-12-19T00:00:00.000Z";
    sqlite
      .prepare(
        "INSERT INTO friends (id, name, description, avatar_url, site_url, status, sort_order, created_at, updated_at) VALUES (1, 'Alice', '', 'https://remote.example/avatar.png', 'https://alice.example', 'approved', 0, ?, ?)",
      )
      .run(now, now);

    const env = {
      DB: d1,
      IMAGES: createMockImagesBinding({
        inputWidth: 400,
        inputHeight: 400,
        outputBytes: makeFakeWebpBytes(40),
      }),
    } as unknown as RinEnv;

    const storedCalls: Array<{ file: File; options: Record<string, unknown> }> = [];
    const syncedRefs: Array<Record<string, unknown>> = [];
    const emit = {
      async bail(event: string, payload: unknown) {
        if (event === "media:store-image") {
          const p = payload as { file: File; options: Record<string, unknown> };
          storedCalls.push(p);
          return {
            id: 99,
            key: "uploads/2026/12/friend-1.webp",
            url: "/blob/uploads/2026/12/friend-1.webp",
            mimeType: p.file.type,
            sizeBytes: p.file.size,
            width: p.options.width ?? null,
            height: p.options.height ?? null,
            storageBackend: "r2",
            uploaderId: null,
            createdAt: now,
            referenceCount: 0,
            references: [],
            categories: [],
            variants: [],
          };
        }
        return undefined;
      },
      async parallel(event: string, payload: unknown) {
        if (event === "media:sync-references") {
          syncedRefs.push(payload as Record<string, unknown>);
        }
        return [];
      },
    };

    const res = await localizeFriendAvatarsByIds(
      { db: d1, rawDb: d1, env, selfOrigin: "https://blog.example" },
      [1],
      {
        emit: emit as never,
        fetchImpl: (async () =>
          new Response(makeFakePngBytes(300), {
            status: 200,
            headers: { "Content-Type": "image/png" },
          })) as unknown as typeof fetch,
      },
    );

    expect(res.localizedCount).toBe(1);
    expect(storedCalls).toHaveLength(1);
    expect(storedCalls[0]!.file.type).toBe("image/webp");
    expect(storedCalls[0]!.file.name).toBe("friend-1.webp");
    expect(storedCalls[0]!.options.skipAutoCompress).toBe(true);
    expect(storedCalls[0]!.options.width).toBe(128);
    expect(storedCalls[0]!.options.height).toBe(128);
    expect(syncedRefs).toHaveLength(1);
    expect(syncedRefs[0]!.refKind).toBe("friend");
    expect(syncedRefs[0]!.refId).toBe(1);
    expect(syncedRefs[0]!.refLabel).toBe("Alice");
  });
});

describe("recompressFriendAvatarsByIds", () => {
  test("browser fallback returns only oversized local raster targets (skips SVG/ICO, external, already compact)", async () => {
    const { sqlite, d1 } = setupDb();
    const now = "2026-12-19T00:00:00.000Z";
    const insertFriend = sqlite.prepare(
      "INSERT INTO friends (id, name, description, avatar_url, site_url, status, sort_order, created_at, updated_at) VALUES (?, ?, '', ?, ?, 'approved', 0, ?, ?)",
    );
    const insertAsset = sqlite.prepare(
      "INSERT INTO media_assets (id, key, url, mime_type, size_bytes, width, height, storage_backend, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'r2', ?)",
    );

    insertFriend.run(1, "Big", "/blob/uploads/big.png", "https://a.example", now, now);
    insertAsset.run(
      1,
      "uploads/big.png",
      "/blob/uploads/big.png",
      "image/png",
      90000,
      512,
      512,
      now,
    );

    insertFriend.run(2, "Compact", "/blob/uploads/ok.webp", "https://b.example", now, now);
    insertAsset.run(
      2,
      "uploads/ok.webp",
      "/blob/uploads/ok.webp",
      "image/webp",
      4096,
      128,
      128,
      now,
    );

    insertFriend.run(3, "Svg", "/blob/uploads/logo.svg", "https://c.example", now, now);
    insertAsset.run(
      3,
      "uploads/logo.svg",
      "/blob/uploads/logo.svg",
      "image/svg+xml",
      50000,
      null,
      null,
      now,
    );

    insertFriend.run(4, "Ext", "https://other.example/a.png", "https://d.example", now, now);

    const env = { DB: d1 } as unknown as RinEnv;
    const res = await recompressFriendAvatarsByIds({
      db: d1,
      rawDb: d1,
      env,
      selfOrigin: "https://blog.example",
    });

    expect(res.mode).toBe("browser");
    expect(res.targets).toEqual([
      { friendId: 1, avatarUrl: "/blob/uploads/big.png", sizeBytes: 90000 },
    ]);

    const forced = await recompressFriendAvatarsByIds(
      { db: d1, rawDb: d1, env, selfOrigin: "https://blog.example" },
      { force: true },
    );
    expect(forced.mode).toBe("browser");
    expect(forced.targets?.map((t) => t.friendId)).toEqual([1, 2]);
  });

  test("server sync mode compresses oversized avatars, reports savedBytes, and preserves shared or referenced assets", async () => {
    const { sqlite, d1 } = setupDb();
    const now = "2026-12-19T00:00:00.000Z";
    const bigBytes = makeFakePngBytes(4096);
    const compactBytes = makeFakeWebpBytes(512);
    const r2 = createMockR2Bucket({
      "uploads/old-solo.png": bigBytes,
      "uploads/old-shared.png": bigBytes,
      "uploads/old-in-entry.png": bigBytes,
    });

    sqlite
      .prepare(
        "INSERT INTO friends (id, name, description, avatar_url, site_url, status, sort_order, created_at, updated_at) VALUES (1, 'Solo', '', '/blob/uploads/old-solo.png', 'https://solo.example', 'approved', 0, ?, ?), (2, 'SharedA', '', '/blob/uploads/old-shared.png', 'https://sa.example', 'approved', 0, ?, ?), (3, 'SharedB', '', '/blob/uploads/old-shared.png', 'https://sb.example', 'approved', 0, ?, ?), (4, 'InEntry', '', '/blob/uploads/old-in-entry.png', 'https://ie.example', 'approved', 0, ?, ?)",
      )
      .run(now, now, now, now, now, now, now, now);
    sqlite
      .prepare(
        "INSERT INTO media_assets (id, key, url, mime_type, size_bytes, width, height, storage_backend, created_at) VALUES (10, 'uploads/old-solo.png', '/blob/uploads/old-solo.png', 'image/png', 4096, 512, 512, 'r2', ?), (11, 'uploads/old-shared.png', '/blob/uploads/old-shared.png', 'image/png', 4096, 512, 512, 'r2', ?), (12, 'uploads/old-in-entry.png', '/blob/uploads/old-in-entry.png', 'image/png', 4096, 512, 512, 'r2', ?)",
      )
      .run(now, now, now);
    sqlite
      .prepare(
        "INSERT INTO media_references (media_key, ref_kind, ref_id, ref_label) VALUES ('/blob/uploads/old-in-entry.png', 'entry', 100, 'Post')",
      )
      .run();

    const env = {
      DB: d1,
      R2: r2.bucket,
      IMAGES: createMockImagesBinding({
        inputWidth: 512,
        inputHeight: 512,
        outputBytes: compactBytes,
      }),
    } as unknown as RinEnv;

    let nextAssetId = 20;
    const cleanedIds: number[] = [];
    const emit = {
      async bail(event: string, payload: unknown) {
        if (event === "media:store-image") {
          const id = nextAssetId++;
          return {
            id,
            key: `uploads/new-${id}.webp`,
            url: `/blob/uploads/new-${id}.webp`,
            mimeType: "image/webp",
            sizeBytes: compactBytes.byteLength,
            width: 128,
            height: 128,
            storageBackend: "r2",
            uploaderId: null,
            createdAt: now,
            referenceCount: 0,
            references: [],
            categories: [],
            variants: [],
          };
        }
        if (event === "media:cleanup-unreferenced") {
          const p = payload as { assetIds: number[] };
          cleanedIds.push(...p.assetIds);
          return cleanupUnreferencedMediaAssets(d1, env, p.assetIds);
        }
        return undefined;
      },
      async parallel() {
        return [];
      },
    };

    const res = await recompressFriendAvatarsByIds(
      { db: d1, rawDb: d1, env, selfOrigin: "https://blog.example" },
      { ids: [1, 2, 4], emit: emit as never },
    );

    expect(res.mode).toBe("sync");
    expect(res.compressedCount).toBe(3);
    expect(res.failedCount).toBe(0);
    expect(res.savedBytes).toBe((4096 - 512) * 3);
    // old-solo (id 10) is unreferenced -> cleaned up
    // old-shared (id 11) is still used by friend #3 -> preserved
    // old-in-entry (id 12) is still referenced by entry #100 -> preserved
    expect(cleanedIds).toEqual([10, 12]);
    expect(r2.store.has("uploads/old-solo.png")).toBe(false);
    expect(r2.store.has("uploads/old-shared.png")).toBe(true);
    expect(r2.store.has("uploads/old-in-entry.png")).toBe(true);
  });

  test("server mode chunks into TASK_QUEUE when >15 candidates", async () => {
    const { sqlite, d1 } = setupDb();
    const now = "2026-12-19T00:00:00.000Z";
    for (let i = 1; i <= 16; i++) {
      sqlite
        .prepare(
          "INSERT INTO friends (id, name, description, avatar_url, site_url, status, sort_order, created_at, updated_at) VALUES (?, ?, '', ?, ?, 'approved', 0, ?, ?)",
        )
        .run(i, `F${i}`, `/blob/uploads/f${i}.png`, `https://f${i}.example`, now, now);
      sqlite
        .prepare(
          "INSERT INTO media_assets (id, key, url, mime_type, size_bytes, width, height, storage_backend, created_at) VALUES (?, ?, ?, 'image/png', 50000, 400, 400, 'r2', ?)",
        )
        .run(i, `uploads/f${i}.png`, `/blob/uploads/f${i}.png`, now);
    }

    const queued: unknown[] = [];
    const env = {
      DB: d1,
      IMAGES: createMockImagesBinding({}),
      TASK_QUEUE: {
        async send(msg: unknown) {
          queued.push(msg);
        },
        async sendBatch(batch: Array<{ body: unknown }>) {
          for (const item of batch) queued.push(item.body);
        },
      },
    } as unknown as RinEnv;

    const res = await recompressFriendAvatarsByIds(
      { db: d1, rawDb: d1, env, selfOrigin: "https://blog.example" },
      { allowQueue: true },
    );
    expect(res.mode).toBe("queue");
    expect(res.queuedCount).toBe(16);
    expect(queued.length).toBe(2);
  });
});

describe("media storeUploadedImage skipAutoCompress", () => {
  test("does not enqueue media-compress when skipAutoCompress is true", async () => {
    const { d1 } = setupDb();
    const r2 = createMockR2Bucket();
    let enqueued = 0;
    const env = {
      DB: d1,
      R2: r2.bucket,
      IMAGES: createMockImagesBinding({}),
      TASK_QUEUE: {
        async send() {
          enqueued += 1;
        },
      },
    } as unknown as RinEnv;

    const ctx = {
      env,
      get: (key: string) => (key === "db" || key === "rawDb" ? d1 : undefined),
    } as never;
    const file = new File([makeFakeWebpBytes(64)], "friend-1.webp", { type: "image/webp" });

    await storeUploadedImage(ctx, file, null, {
      width: 128,
      height: 128,
      skipAutoCompress: true,
    });
    expect(enqueued).toBe(0);
  });
});
