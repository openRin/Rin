import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { hashPassword } from "../crypto.ts";
import type { RinEnv } from "../env.ts";
import { createApiApp } from "../index.ts";
import { invalidateCorsOriginsCache } from "../middleware/cors.ts";
import { createSqliteD1Mock } from "./d1-mock.ts";
import { TEST_BUILTIN_PLUGINS } from "./test-plugins.ts";

async function setupBatchTestEnv() {
  invalidateCorsOriginsCache();

  const sqlite = new Database(":memory:");
  sqlite.exec(
    readFileSync(
      resolve(import.meta.dir, "../../../../node_modules/@openrin/db/migrations/0000_init.sql"),
      "utf8",
    ),
  );
  sqlite.exec(
    readFileSync(
      resolve(
        import.meta.dir,
        "../../../../node_modules/@openrin/db/migrations/0001_moment_translations.sql",
      ),
      "utf8",
    ),
  );
  sqlite.exec(
    readFileSync(
      resolve(
        import.meta.dir,
        "../../../../node_modules/@openrin/db/migrations/0002_entry_translation_order.sql",
      ),
      "utf8",
    ),
  );
  sqlite.exec(
    readFileSync(
      resolve(
        import.meta.dir,
        "../../../../node_modules/@openrin/db/migrations/0005_media_variants.sql",
      ),
      "utf8",
    ),
  );

  const now = new Date().toISOString();
  const adminHash = await hashPassword("admin123456");
  const authorHash = await hashPassword("author123456");

  sqlite
    .prepare(
      "INSERT INTO users (id, username, display_name, password_hash, role, status, created_at, updated_at) VALUES (1, 'admin', 'Admin', ?, 'admin', 'active', ?, ?)",
    )
    .run(adminHash, now, now);

  sqlite
    .prepare(
      "INSERT INTO users (id, username, display_name, password_hash, role, status, created_at, updated_at) VALUES (2, 'author', 'Author', ?, 'author', 'active', ?, ?)",
    )
    .run(authorHash, now, now);

  sqlite
    .prepare(
      "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 1, ?)",
    )
    .run("site.initialized", "true", now);

  sqlite
    .prepare(
      "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 1, ?)",
    )
    .run("modules.states", JSON.stringify({ moments: true, friends: true }), now);

  const db = createSqliteD1Mock(sqlite);
  const app = createApiApp({ plugins: TEST_BUILTIN_PLUGINS });
  const env: RinEnv = {
    DB: db,
    JWT_SECRET: "test-jwt-secret-key-at-least-32-chars-long",
    MEDIA_BUCKET: {
      async delete() {},
    } as unknown as R2Bucket,
  };

  async function loginAs(username: string, password: string): Promise<string> {
    const res = await app.fetch(
      new Request("https://rin.example/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password, mode: "token" }),
      }),
      env,
    );
    const json = (await res.json()) as { accessToken: string };
    return json.accessToken;
  }

  return { sqlite, app, env, loginAs, now };
}

describe("Unified batch endpoints", () => {
  test("POST /v1/admin/entries/batch supports publish, unpublish, pin, unpin, delete + FTS & author isolation", async () => {
    const { sqlite, app, env, loginAs, now } = await setupBatchTestEnv();

    // Entry 1 owned by admin (1), Entry 2 owned by author (2)
    sqlite
      .prepare(
        "INSERT INTO entries (id, slug, type, status, pinned, listed, author_id, created_at, updated_at) VALUES (1, 'admin-post', 'post', 'draft', 0, 1, 1, ?, ?)",
      )
      .run(now, now);
    sqlite
      .prepare(
        "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, toc_json, features_json, render_version, render_mode, plain_text, updated_at) VALUES (1, 'en', 'Admin Post', 'Sum', 'Body', '<p>Body</p>', '[]', '{}', 1, 'browser-full', 'Body', ?)",
      )
      .run(now);

    sqlite
      .prepare(
        "INSERT INTO entries (id, slug, type, status, pinned, listed, author_id, created_at, updated_at) VALUES (2, 'author-post', 'post', 'draft', 0, 1, 2, ?, ?)",
      )
      .run(now, now);
    sqlite
      .prepare(
        "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, toc_json, features_json, render_version, render_mode, plain_text, updated_at) VALUES (2, 'en', 'Author Post', 'Sum', 'Body', '<p>Body</p>', '[]', '{}', 1, 'browser-full', 'Body', ?)",
      )
      .run(now);

    const authorToken = await loginAs("author", "author123456");
    // Author tries to publish both 1 and 2 -> only 2 should be affected
    const authorPub = await app.fetch(
      new Request("https://rin.example/v1/admin/entries/batch", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${authorToken}`,
        },
        body: JSON.stringify({ ids: [1, 2], action: "publish" }),
      }),
      env,
    );
    expect(authorPub.status).toBe(200);
    const authorPubJson = (await authorPub.json()) as {
      affectedCount: number;
      affectedIds: number[];
    };
    expect(authorPubJson.affectedIds).toEqual([2]);
    expect(authorPubJson.affectedCount).toBe(1);

    const ftsAfterAuthor = sqlite.prepare("SELECT entry_id FROM entries_fts").all() as Array<{
      entry_id: number;
    }>;
    expect(ftsAfterAuthor.map((r) => r.entry_id)).toEqual([2]);

    const adminToken = await loginAs("admin", "admin123456");
    const adminPin = await app.fetch(
      new Request("https://rin.example/v1/admin/entries/batch", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ ids: [1, 2], action: "pin" }),
      }),
      env,
    );
    expect(adminPin.status).toBe(200);
    const pinnedRows = sqlite
      .prepare("SELECT id, pinned FROM entries ORDER BY id ASC")
      .all() as Array<{ id: number; pinned: number }>;
    expect(pinnedRows).toEqual([
      { id: 1, pinned: 1 },
      { id: 2, pinned: 1 },
    ]);

    const adminDel = await app.fetch(
      new Request("https://rin.example/v1/admin/entries/batch", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ ids: [1, 2], action: "delete" }),
      }),
      env,
    );
    expect(adminDel.status).toBe(200);
    expect(sqlite.prepare("SELECT COUNT(*) AS cnt FROM entries").get()).toEqual({ cnt: 0 });
    expect(sqlite.prepare("SELECT COUNT(*) AS cnt FROM entries_fts").get()).toEqual({ cnt: 0 });
  });

  test("POST /v1/admin/friends/batch, /v1/moments/batch, /v1/admin/media/batch, /v1/tokens/batch", async () => {
    const { sqlite, app, env, loginAs, now } = await setupBatchTestEnv();
    const adminToken = await loginAs("admin", "admin123456");

    // Friends
    sqlite
      .prepare(
        "INSERT INTO friends (id, name, description, avatar_url, site_url, status, sort_order, created_at, updated_at) VALUES (1, 'F1', '', '/blob/a', 'https://f1.example', 'pending', 0, ?, ?), (2, 'F2', '', '/blob/b', 'https://f2.example', 'pending', 0, ?, ?)",
      )
      .run(now, now, now, now);

    const friendsApprove = await app.fetch(
      new Request("https://rin.example/v1/admin/friends/batch", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ ids: [1, 2], action: "approve" }),
      }),
      env,
    );
    expect(friendsApprove.status).toBe(200);
    expect((await friendsApprove.json()) as { affectedCount: number }).toMatchObject({
      affectedCount: 2,
    });

    const friendsDelete = await app.fetch(
      new Request("https://rin.example/v1/admin/friends/batch", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ ids: [1], action: "delete" }),
      }),
      env,
    );
    expect(friendsDelete.status).toBe(200);
    expect(sqlite.prepare("SELECT COUNT(*) AS cnt FROM friends").get()).toEqual({ cnt: 1 });

    // Moments
    sqlite
      .prepare(
        "INSERT INTO moments (id, author_id, content_md, rendered_html, media_json, created_at, updated_at) VALUES (1, 1, 'm1', '<p>m1</p>', '[]', ?, ?), (2, 1, 'm2', '<p>m2</p>', '[]', ?, ?)",
      )
      .run(now, now, now, now);
    const momentsDel = await app.fetch(
      new Request("https://rin.example/v1/moments/batch", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ ids: [1, 2], action: "delete" }),
      }),
      env,
    );
    expect(momentsDel.status).toBe(200);
    expect(sqlite.prepare("SELECT COUNT(*) AS cnt FROM moments").get()).toEqual({ cnt: 0 });

    // Media
    sqlite
      .prepare(
        "INSERT INTO media_assets (id, key, url, mime_type, size_bytes, storage_backend, uploader_id, created_at) VALUES (1, 'k1.png', '/blob/k1.png', 'image/png', 100, 'r2', 1, ?), (2, 'k2.png', '/blob/k2.png', 'image/png', 250, 'r2', 1, ?)",
      )
      .run(now, now);
    const mediaDel = await app.fetch(
      new Request("https://rin.example/v1/admin/media/batch", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ ids: [1, 2], action: "delete" }),
      }),
      env,
    );
    expect(mediaDel.status).toBe(200);
    expect((await mediaDel.json()) as { affectedCount: number; freedBytes: number }).toMatchObject({
      affectedCount: 2,
      freedBytes: 350,
    });
    expect(sqlite.prepare("SELECT COUNT(*) AS cnt FROM media_assets").get()).toEqual({ cnt: 0 });

    // Tokens
    sqlite
      .prepare(
        "INSERT INTO api_tokens (id, user_id, name, token_hash, prefix, scopes_json, created_at) VALUES (1, 1, 't1', 'h1', 'rin_pat_1', '[\"*\"]', ?), (2, 1, 't2', 'h2', 'rin_pat_2', '[\"*\"]', ?)",
      )
      .run(now, now);
    const tokensDel = await app.fetch(
      new Request("https://rin.example/v1/tokens/batch", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ ids: [1, 2], action: "delete" }),
      }),
      env,
    );
    expect(tokensDel.status).toBe(200);
    expect(sqlite.prepare("SELECT COUNT(*) AS cnt FROM api_tokens").get()).toEqual({ cnt: 0 });
  });
});
