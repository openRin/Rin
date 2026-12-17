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

async function setupBatchCommentTestEnv() {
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
        "../../../../node_modules/@openrin/db/migrations/0002_entry_translation_order.sql",
      ),
      "utf8",
    ),
  );

  const now = new Date().toISOString();
  const adminHash = await hashPassword("admin123456");
  const readerHash = await hashPassword("reader123456");

  sqlite
    .prepare(
      "INSERT INTO users (id, username, display_name, password_hash, role, status, created_at, updated_at) VALUES (1, 'admin', 'Admin', ?, 'admin', 'active', ?, ?)",
    )
    .run(adminHash, now, now);

  sqlite
    .prepare(
      "INSERT INTO users (id, username, display_name, password_hash, role, status, created_at, updated_at) VALUES (2, 'reader', 'Reader', ?, 'reader', 'active', ?, ?)",
    )
    .run(readerHash, now, now);

  sqlite
    .prepare(
      "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 1, ?)",
    )
    .run("site.initialized", "true", now);

  sqlite
    .prepare(
      "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 1, ?)",
    )
    .run("modules.states", JSON.stringify({ comments: true }), now);

  sqlite
    .prepare(
      "INSERT INTO entries (id, slug, type, status, author_id, created_at, updated_at, published_at) VALUES (1, 'hello', 'post', 'published', 1, ?, ?, ?)",
    )
    .run(now, now, now);

  const d1 = createSqliteD1Mock(sqlite);
  let rtt = 0;
  const wrapBatch = (batchFn: D1Database["batch"]) => {
    return (...args: Parameters<D1Database["batch"]>) => {
      rtt += 1;
      return batchFn(...args);
    };
  };
  const countedD1 = {
    prepare: d1.prepare.bind(d1),
    exec: d1.exec.bind(d1),
    dump: d1.dump.bind(d1),
    batch: wrapBatch(d1.batch.bind(d1)),
    withSession(constraintOrBookmark?: string) {
      const session = d1.withSession(constraintOrBookmark);
      return {
        ...session,
        batch: wrapBatch(session.batch.bind(session)),
      };
    },
  } as unknown as D1Database;

  const env: RinEnv = {
    DB: countedD1,
    JWT_SECRET: "test-jwt-secret-key-for-comments-batch-1234",
  };
  const app = createApiApp({ plugins: TEST_BUILTIN_PLUGINS });

  async function login(username: string, password: string): Promise<string> {
    const res = await app.fetch(
      new Request("https://rin.example/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password, mode: "token" }),
      }),
      env,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { accessToken: string };
    return body.accessToken;
  }

  const adminToken = await login("admin", "admin123456");
  const readerToken = await login("reader", "reader123456");

  // Warm feature cache so batch requests only count their own DB RTTs
  const warmRes = await app.fetch(
    new Request("https://rin.example/v1/admin/comments", {
      headers: { Authorization: `Bearer ${adminToken}` },
    }),
    env,
  );
  expect(warmRes.status).toBe(200);

  return {
    sqlite,
    app,
    env,
    adminToken,
    readerToken,
    resetRtt: () => {
      rtt = 0;
    },
    getRtt: () => rtt,
    now,
  };
}

function insertComment(
  sqlite: Database,
  opts: { id: number; status: string; parentId?: number | null; now: string },
) {
  sqlite
    .prepare(
      "INSERT INTO comments (id, entry_id, user_id, parent_id, guest_name, guest_email, guest_website, content, status, created_at, updated_at) VALUES (?, 1, NULL, ?, ?, '', '', ?, ?, ?, ?)",
    )
    .run(
      opts.id,
      opts.parentId ?? null,
      `Guest ${opts.id}`,
      `Comment body ${opts.id}`,
      opts.status,
      opts.now,
      opts.now,
    );
}

describe("POST /v1/admin/comments/batch", () => {
  test("batch approve and reject update statuses, bump cacheEpoch, and use 1 batch RTT", async () => {
    const { sqlite, app, env, adminToken, resetRtt, getRtt, now } =
      await setupBatchCommentTestEnv();

    insertComment(sqlite, { id: 10, status: "pending", now });
    insertComment(sqlite, { id: 11, status: "rejected", now });
    insertComment(sqlite, { id: 12, status: "pending", now });

    resetRtt();
    const approveRes = await app.fetch(
      new Request("https://rin.example/v1/admin/comments/batch", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ ids: [10, 11], action: "approve" }),
      }),
      env,
    );
    expect(approveRes.status).toBe(200);
    expect(getRtt()).toBe(1);
    const approveBody = (await approveRes.json()) as {
      ok: boolean;
      action: string;
      affectedCount: number;
      affectedIds: number[];
      cacheEpoch: number;
    };
    expect(approveBody.ok).toBe(true);
    expect(approveBody.action).toBe("approve");
    expect(approveBody.affectedCount).toBe(2);
    expect(approveBody.affectedIds.sort((a, b) => a - b)).toEqual([10, 11]);
    expect(approveBody.cacheEpoch).toBeGreaterThanOrEqual(2);

    const rowsAfterApprove = sqlite
      .prepare("SELECT id, status FROM comments ORDER BY id ASC")
      .all() as Array<{ id: number; status: string }>;
    expect(rowsAfterApprove).toEqual([
      { id: 10, status: "approved" },
      { id: 11, status: "approved" },
      { id: 12, status: "pending" },
    ]);

    const rejectRes = await app.fetch(
      new Request("https://rin.example/v1/admin/comments/batch", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ ids: [10, 12], action: "reject" }),
      }),
      env,
    );
    expect(rejectRes.status).toBe(200);
    const rejectBody = (await rejectRes.json()) as {
      ok: boolean;
      action: string;
      affectedCount: number;
      affectedIds: number[];
      cacheEpoch: number;
    };
    expect(rejectBody.action).toBe("reject");
    expect(rejectBody.affectedCount).toBe(2);
    expect(rejectBody.cacheEpoch).toBeGreaterThan(approveBody.cacheEpoch);

    const rowsAfterReject = sqlite
      .prepare("SELECT id, status FROM comments ORDER BY id ASC")
      .all() as Array<{ id: number; status: string }>;
    expect(rowsAfterReject).toEqual([
      { id: 10, status: "rejected" },
      { id: 11, status: "approved" },
      { id: 12, status: "rejected" },
    ]);
  });

  test("batch delete detaches surviving child replies and handles duplicates & missing IDs", async () => {
    const { sqlite, app, env, adminToken, now } = await setupBatchCommentTestEnv();

    insertComment(sqlite, { id: 20, status: "approved", now });
    insertComment(sqlite, { id: 21, status: "approved", parentId: 20, now });
    insertComment(sqlite, { id: 22, status: "pending", now });

    const delRes = await app.fetch(
      new Request("https://rin.example/v1/admin/comments/batch", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ ids: [20, 20, 22, 9999], action: "delete" }),
      }),
      env,
    );
    expect(delRes.status).toBe(200);
    const delBody = (await delRes.json()) as {
      ok: boolean;
      action: string;
      affectedCount: number;
      affectedIds: number[];
    };
    expect(delBody.ok).toBe(true);
    expect(delBody.action).toBe("delete");
    expect(delBody.affectedCount).toBe(2);
    expect(delBody.affectedIds.sort((a, b) => a - b)).toEqual([20, 22]);

    const remaining = sqlite
      .prepare("SELECT id, parent_id FROM comments ORDER BY id ASC")
      .all() as Array<{ id: number; parent_id: number | null }>;
    expect(remaining).toEqual([{ id: 21, parent_id: null }]);
  });

  test("chunks >80 IDs cleanly under D1 parameter limits", async () => {
    const { sqlite, app, env, adminToken, now } = await setupBatchCommentTestEnv();

    const ids: number[] = [];
    for (let i = 1; i <= 120; i++) {
      insertComment(sqlite, { id: 100 + i, status: "pending", now });
      ids.push(100 + i);
    }

    const res = await app.fetch(
      new Request("https://rin.example/v1/admin/comments/batch", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ ids, action: "reject" }),
      }),
      env,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { affectedCount: number };
    expect(body.affectedCount).toBe(120);

    const rejectedCount = sqlite
      .prepare("SELECT COUNT(*) AS cnt FROM comments WHERE status = 'rejected'")
      .get() as { cnt: number };
    expect(rejectedCount.cnt).toBe(120);
  });

  test("rejects invalid payloads and unauthorized callers", async () => {
    const { app, env, adminToken, readerToken } = await setupBatchCommentTestEnv();

    const unauthRes = await app.fetch(
      new Request("https://rin.example/v1/admin/comments/batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: [1], action: "delete" }),
      }),
      env,
    );
    expect(unauthRes.status).toBe(401);

    const forbiddenRes = await app.fetch(
      new Request("https://rin.example/v1/admin/comments/batch", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${readerToken}`,
        },
        body: JSON.stringify({ ids: [1], action: "delete" }),
      }),
      env,
    );
    expect(forbiddenRes.status).toBe(403);

    const badPayloads = [
      { ids: [], action: "delete" },
      { ids: [0], action: "delete" },
      { ids: Array.from({ length: 201 }, (_, i) => i + 1), action: "delete" },
      { ids: [1], action: "spam" },
    ];
    for (const payload of badPayloads) {
      const badRes = await app.fetch(
        new Request("https://rin.example/v1/admin/comments/batch", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${adminToken}`,
          },
          body: JSON.stringify(payload),
        }),
        env,
      );
      expect(badRes.status).toBe(400);
    }
  });

  test("GET /v1/admin/comments/entries summarizes commented articles and ?entryId filters comments", async () => {
    const { sqlite, app, env, adminToken } = await setupBatchCommentTestEnv();
    const now = new Date().toISOString();

    sqlite
      .prepare(
        "INSERT INTO entries (id, slug, type, status, author_id, created_at, updated_at, published_at) VALUES (2, 'second-post', 'post', 'published', 1, ?, ?, ?)",
      )
      .run(now, now, now);
    sqlite
      .prepare(
        "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, sort_order) VALUES (1, 'en', 'First Post', '', '', '', 0), (2, 'en', 'Second Post', '', '', '', 0)",
      )
      .run();

    sqlite
      .prepare(
        "INSERT INTO comments (entry_id, guest_name, guest_email, guest_website, content, status, created_at, updated_at) VALUES " +
          "(1, 'Alice', 'a@example.com', '', 'c1', 'approved', '2026-12-10T01:00:00Z', '2026-12-10T01:00:00Z'), " +
          "(1, 'Bob', 'b@example.com', '', 'c2', 'pending', '2026-12-10T02:00:00Z', '2026-12-10T02:00:00Z'), " +
          "(2, 'Carol', 'c@example.com', '', 'c3', 'pending', '2026-12-11T03:00:00Z', '2026-12-11T03:00:00Z')",
      )
      .run();

    const entriesRes = await app.fetch(
      new Request("https://rin.example/v1/admin/comments/entries", {
        headers: { Authorization: `Bearer ${adminToken}` },
      }),
      env,
    );
    expect(entriesRes.status).toBe(200);
    const entriesJson = (await entriesRes.json()) as {
      items: Array<{
        entryId: number;
        entryTitle: string;
        totalCount: number;
        pendingCount: number;
        approvedCount: number;
      }>;
    };
    expect(entriesJson.items.map((e) => e.entryId)).toEqual([2, 1]);
    expect(entriesJson.items[0]).toMatchObject({
      entryId: 2,
      entryTitle: "Second Post",
      totalCount: 1,
      pendingCount: 1,
      approvedCount: 0,
    });
    expect(entriesJson.items[1]).toMatchObject({
      entryId: 1,
      entryTitle: "First Post",
      totalCount: 2,
      pendingCount: 1,
      approvedCount: 1,
    });

    const filteredRes = await app.fetch(
      new Request("https://rin.example/v1/admin/comments?entryId=1", {
        headers: { Authorization: `Bearer ${adminToken}` },
      }),
      env,
    );
    expect(filteredRes.status).toBe(200);
    const filteredJson = (await filteredRes.json()) as {
      items: Array<{ entryId: number; content: string }>;
    };
    expect(filteredJson.items).toHaveLength(2);
    expect(filteredJson.items.every((c) => c.entryId === 1)).toBe(true);
  });
});
