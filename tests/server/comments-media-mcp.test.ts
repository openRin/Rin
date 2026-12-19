import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { BUNDLED_MIGRATIONS } from "@openrin/db/migrations";
import { createApiApp } from "@openrin/server";
import { sha256Hex } from "@openrin/server/crypto";
import { BUNDLED_PLUGIN_MIGRATIONS } from "../../.rin/generated/plugin-migrations.ts";
import { BUNDLED_SERVER_PLUGINS } from "../../.rin/generated/server-plugins.ts";
import { createSqliteD1Mock } from "./d1-mock.ts";

// Valid 1x1 transparent PNG in base64
const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

function createMockR2Bucket() {
  const store = new Map<
    string,
    { bytes: Uint8Array; httpMetadata?: R2HTTPMetadata; uploaded: Date }
  >();
  return {
    store,
    bucket: {
      async put(
        key: string,
        value: ArrayBuffer | Uint8Array | string,
        opts?: { httpMetadata?: R2HTTPMetadata },
      ) {
        const bytes =
          typeof value === "string"
            ? new TextEncoder().encode(value)
            : value instanceof Uint8Array
              ? value
              : new Uint8Array(value);
        store.set(key, { bytes, httpMetadata: opts?.httpMetadata, uploaded: new Date() });
        return { key, size: bytes.byteLength };
      },
      async get(key: string) {
        const item = store.get(key);
        if (!item) return null;
        return {
          key,
          size: item.bytes.byteLength,
          httpMetadata: item.httpMetadata,
          async arrayBuffer() {
            return item.bytes.buffer.slice(
              item.bytes.byteOffset,
              item.bytes.byteOffset + item.bytes.byteLength,
            );
          },
        };
      },
      async head(key: string) {
        const item = store.get(key);
        return item ? { key, size: item.bytes.byteLength, httpMetadata: item.httpMetadata } : null;
      },
      async createMultipartUpload() {
        return {};
      },
      async delete(keys: string | string[]) {
        const list = Array.isArray(keys) ? keys : [keys];
        for (const k of list) store.delete(k);
      },
      async list(opts?: { prefix?: string; limit?: number; cursor?: string }) {
        const prefix = opts?.prefix ?? "";
        const limit = opts?.limit ?? 1000;
        const matched = [...store.entries()]
          .filter(([k]) => !prefix || k.startsWith(prefix))
          .sort(([a], [b]) => a.localeCompare(b))
          .slice(0, limit)
          .map(([key, val]) => ({
            key,
            size: val.bytes.byteLength,
            uploaded: val.uploaded,
            etag: `"etag-${key}"`,
          }));
        return { objects: matched, truncated: false };
      },
    } as unknown as R2Bucket,
  };
}

async function createTestContext() {
  const sqlite = new Database(":memory:");
  sqlite.exec(
    "CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)",
  );
  for (const m of [...BUNDLED_MIGRATIONS, ...BUNDLED_PLUGIN_MIGRATIONS]) {
    sqlite.exec(m.sql);
  }
  const d1 = createSqliteD1Mock(sqlite);
  const now = new Date().toISOString();
  const token = "rin_pat_comments_media_mcp_test";
  const tokenHash = await sha256Hex(token);

  sqlite.run(
    "INSERT INTO users (id, username, display_name, role, status, created_at, updated_at) VALUES (1, 'admin', 'Admin', 'admin', 'active', ?, ?)",
    [now, now],
  );
  sqlite.run(
    "INSERT INTO api_tokens (id, user_id, name, token_hash, prefix, created_at) VALUES (1, 1, 'test', ?, 'rin_pat_', ?)",
    [tokenHash, now],
  );
  sqlite.run(
    "INSERT INTO entries (id, slug, type, status, author_id, published_at, created_at, updated_at) VALUES (1, 'hello', 'post', 'published', 1, ?, ?, ?)",
    [now, now, now],
  );

  const mockR2 = createMockR2Bucket();
  const app = createApiApp({ plugins: BUNDLED_SERVER_PLUGINS });
  const env = {
    DB: d1,
    MEDIA: mockR2.bucket,
    RIN_SIGNING_SECRET: "test-secret-1234567890",
  } as never;
  const authHeaders = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };

  async function callMcp(id: number, name: string, args: Record<string, unknown>) {
    const res = await app.fetch(
      new Request("http://localhost/mcp", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      }),
      env,
    );
    const json = (await res.json()) as {
      result?: { isError?: boolean; content?: Array<{ text: string }> };
    };
    const text = json.result?.content?.[0]?.text ?? "{}";
    return {
      status: res.status,
      isError: Boolean(json.result?.isError),
      data: JSON.parse(text) as Record<string, unknown>,
    };
  }

  return { sqlite, mockR2, app, env, authHeaders, callMcp };
}

describe("Comments CRUD & MCP + Media MCP & Unexpected Files", () => {
  test("create_comment, update_comment, and delete_comment work via API and MCP", async () => {
    const { app, env, authHeaders, callMcp } = await createTestContext();

    // 1. Create comment via MCP with custom timestamp (migration use case)
    const created = await callMcp(1, "create_comment", {
      entryId: 1,
      content: "Migrated comment body",
      guestName: "Alice",
      guestEmail: "alice@example.com",
      status: "approved",
      createdAt: "2024-05-01T10:00:00.000Z",
    });
    expect(created.status).toBe(200);
    expect(created.isError).toBe(false);
    const comment = created.data.comment as { id: number; content: string; createdAt: string };
    expect(comment.content).toBe("Migrated comment body");
    expect(comment.createdAt).toBe("2024-05-01T10:00:00.000Z");

    // 2. Edit comment content via MCP
    const updated = await callMcp(2, "update_comment", {
      id: comment.id,
      content: "Edited comment body",
      status: "pending",
    });
    expect(updated.isError).toBe(false);
    expect(updated.data.content).toBe("Edited comment body");
    expect(updated.data.status).toBe("pending");

    // 3. Edit comment via Admin HTTP PATCH (Web UI path)
    const patchRes = await app.fetch(
      new Request(`http://localhost/v1/admin/comments/${comment.id}`, {
        method: "PATCH",
        headers: authHeaders,
        body: JSON.stringify({ content: "Edited via web" }),
      }),
      env,
    );
    expect(patchRes.status).toBe(200);
    const patchJson = (await patchRes.json()) as { content: string };
    expect(patchJson.content).toBe("Edited via web");

    // 4. Delete comment via MCP
    const deleted = await callMcp(3, "delete_comment", { id: comment.id });
    expect(deleted.isError).toBe(false);
    expect(deleted.data.ok).toBe(true);
  });

  test("upload_media, delete_media, list_unexpected_media, and delete_unexpected_media protect indexed assets", async () => {
    const { sqlite, mockR2, callMcp } = await createTestContext();

    // 1. Upload image via MCP (base64 PNG)
    const uploaded = await callMcp(10, "upload_media", {
      dataBase64: TINY_PNG_BASE64,
      filename: "pixel.png",
      mimeType: "image/png",
    });
    expect(uploaded.isError).toBe(false);
    const asset = uploaded.data.item as { id: number; key: string; url: string };
    expect(asset.id).toBeGreaterThan(0);
    expect(asset.url).toContain("/blob/");
    expect(mockR2.store.has(asset.key)).toBe(true);

    // 2. Seed an indexed variant AND two unexpected unindexed objects in R2
    sqlite.run(
      "INSERT INTO media_variants (id, asset_id, preset, width, height, key, url, mime_type, size_bytes, created_at) VALUES (1, ?, 'sm', 1, 1, 'variants/pixel-sm.webp', '/blob/variants/pixel-sm.webp', 'image/webp', 10, ?)",
      [asset.id, new Date().toISOString()],
    );
    await mockR2.bucket.put("variants/pixel-sm.webp", new Uint8Array([1, 2, 3]));
    await mockR2.bucket.put("orphan/stray-image.png", new Uint8Array([4, 5, 6, 7]));
    await mockR2.bucket.put("orphan/old-backup.txt", new Uint8Array([8, 9]));

    // 3. List unexpected files via MCP -> only the 2 unindexed files appear
    const unexpected = await callMcp(11, "list_unexpected_media", {});
    expect(unexpected.isError).toBe(false);
    const items = unexpected.data.items as Array<{ key: string; isImage: boolean }>;
    expect(items.map((i) => i.key)).toEqual(["orphan/old-backup.txt", "orphan/stray-image.png"]);
    expect(items.find((i) => i.key === "orphan/stray-image.png")?.isImage).toBe(true);
    expect(items.find((i) => i.key === "orphan/old-backup.txt")?.isImage).toBe(false);

    // 4. Attempt to delete both an indexed key and an unindexed key -> indexed key must be skipped/protected
    const delUnexp = await callMcp(12, "delete_unexpected_media", {
      keys: [asset.key, "variants/pixel-sm.webp", "orphan/stray-image.png"],
    });
    expect(delUnexp.isError).toBe(false);
    expect(delUnexp.data.deletedKeys).toEqual(["orphan/stray-image.png"]);
    expect(delUnexp.data.skippedIndexedKeys).toEqual([asset.key, "variants/pixel-sm.webp"]);
    expect(mockR2.store.has(asset.key)).toBe(true);
    expect(mockR2.store.has("variants/pixel-sm.webp")).toBe(true);
    expect(mockR2.store.has("orphan/stray-image.png")).toBe(false);

    // 5. Delete the indexed media asset via delete_media MCP tool
    const delMedia = await callMcp(13, "delete_media", { id: asset.id });
    expect(delMedia.isError).toBe(false);
    expect(mockR2.store.has(asset.key)).toBe(false);
  });
});
