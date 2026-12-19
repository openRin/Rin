import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { loadCommentNotificationBatch } from "../../plugins/comments/src/server/comment-notifications-query.ts";
import {
  FRIENDS_ORDER_BY,
  NEXT_APPEND_RANK_KEY_SQL,
  reorderFriend,
} from "../../plugins/friends/src/server/friends-reorder.ts";
import { createSqliteD1Mock } from "./d1-mock.ts";

function setupMigratedDb() {
  const sqlite = new Database(":memory:");
  const migrationsDir = resolve(import.meta.dir, "../../migrations");
  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  for (const file of files) {
    sqlite.exec(readFileSync(resolve(migrationsDir, file), "utf8"));
  }
  sqlite.exec("ANALYZE;");
  return sqlite;
}

function explain(sqlite: Database, sql: string, ...params: (string | number | null)[]): string {
  const rows = sqlite.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as Array<{
    detail: string;
  }>;
  return rows.map((r) => r.detail).join(" | ");
}

function seedBaseline(sqlite: Database) {
  const now = "2026-12-19T00:00:00.000Z";
  sqlite
    .prepare(
      "INSERT INTO users (id, username, display_name, email, role, status, created_at, updated_at) VALUES (1, 'admin', 'Admin', 'admin@example.com', 'admin', 'active', ?, ?)",
    )
    .run(now, now);
  sqlite
    .prepare(
      "INSERT INTO entries (id, slug, type, status, author_id, pinned, listed, published_at, created_at, updated_at) VALUES (1, 'hello', 'post', 'published', 1, 0, 1, ?, ?, ?)",
    )
    .run(now, now, now);
  sqlite
    .prepare(
      "INSERT INTO entry_translations (id, entry_id, locale, title, summary, content_md, rendered_html, sort_order, updated_at) VALUES (1, 1, 'zh-CN', '你好世界', '', '', '', 0, ?), (2, 1, 'en', 'Hello World', '', '', '', 1, ?)",
    )
    .run(now, now);
  sqlite.exec(`
    INSERT INTO comments (id, entry_id, user_id, parent_id, guest_name, guest_email, content, status, created_at, updated_at) VALUES
      (1, 1, 1, NULL, '', '', 'root approved', 'approved', '2026-12-19T01:00:00.000Z', '${now}'),
      (2, 1, NULL, 1, 'Guest A', 'a@example.com', 'pending reply', 'pending', '2026-12-19T02:00:00.000Z', '${now}'),
      (3, 1, NULL, NULL, 'Guest B', 'b@example.com', 'rejected note', 'rejected', '2026-12-19T03:00:00.000Z', '${now}');
    INSERT INTO friends (id, name, description, avatar_url, site_url, user_id, status, health_status, last_checked_at, sort_order, rank_key, created_at, updated_at) VALUES
      (1, 'A', '', '/blob/a.png', 'https://a.example', 1, 'approved', 'healthy', '2026-12-18T00:00:00.000Z', 0, 'a0', '${now}', '${now}'),
      (2, 'B', '', '/blob/b.png', 'https://b.example', NULL, 'approved', 'healthy', '2026-12-17T00:00:00.000Z', 1, 'a2', '${now}', '${now}'),
      (3, 'C', '', 'https://c.example/c.png', 'https://c.example', NULL, 'approved', 'unknown', NULL, 2, 'a4', '${now}', '${now}');
  `);
  sqlite.exec("ANALYZE;");
}

describe("social & content plugins SQL query plans (0015_social_perf_indexes)", () => {
  test("comments: status/unfiltered lists avoid temp B-tree, parent/user seeks hit partial indexes", () => {
    const sqlite = setupMigratedDb();
    seedBaseline(sqlite);

    const pendingCount = explain(
      sqlite,
      "SELECT COUNT(*) AS total FROM comments c WHERE c.status = ?",
      "pending",
    );
    expect(pendingCount).toContain("comments_status_created_idx");
    expect(pendingCount).not.toContain("TEMP B-TREE");

    const pendingList = explain(
      sqlite,
      "SELECT c.id FROM comments c WHERE c.status = ? ORDER BY c.created_at DESC, c.id DESC LIMIT 20 OFFSET 0",
      "pending",
    );
    expect(pendingList).toContain("comments_status_created_idx");
    expect(pendingList).not.toContain("TEMP B-TREE");

    const unfilteredList = explain(
      sqlite,
      "SELECT c.id FROM comments c ORDER BY c.created_at DESC, c.id DESC LIMIT 20 OFFSET 0",
    );
    expect(unfilteredList).toContain("comments_created_at_idx");
    expect(unfilteredList).not.toContain("TEMP B-TREE");

    const parentSeek = explain(
      sqlite,
      "UPDATE comments SET parent_id = NULL WHERE parent_id = ?",
      1,
    );
    expect(parentSeek).toContain("comments_parent_id_idx");

    const userSeek = explain(sqlite, "SELECT id FROM comments WHERE user_id = ?", 1);
    expect(userSeek).toContain("comments_user_id_idx");

    const entryCreated = explain(
      sqlite,
      "SELECT id FROM comments WHERE entry_id = ? ORDER BY created_at DESC",
      1,
    );
    expect(entryCreated).toContain("comments_entry_created_idx");
    expect(entryCreated).not.toContain("TEMP B-TREE");
  });

  test("comments: v_comment_entry_summaries pre-aggregates accurately and notification batch runs in 1 RTT", async () => {
    const sqlite = setupMigratedDb();
    seedBaseline(sqlite);

    const plan = explain(
      sqlite,
      "SELECT * FROM v_comment_entry_summaries ORDER BY latest_comment_at DESC",
    );
    expect(plan).toContain("CO-ROUTINE agg");
    expect(plan).toContain("comments_entry_status_idx");
    expect(plan).toContain("entry_translations_entry_order_idx");

    const summary = sqlite
      .prepare("SELECT * FROM v_comment_entry_summaries ORDER BY latest_comment_at DESC")
      .all() as Array<Record<string, unknown>>;
    expect(summary).toHaveLength(1);
    expect(summary[0]).toMatchObject({
      entry_id: 1,
      entry_slug: "hello",
      entry_type: "post",
      entry_title: "你好世界",
      total_count: 3,
      pending_count: 1,
      approved_count: 1,
      rejected_count: 1,
      latest_comment_at: "2026-12-19T03:00:00.000Z",
    });

    const baseD1 = createSqliteD1Mock(sqlite);
    let batchCalls = 0;
    const countingD1 = {
      ...baseD1,
      batch: async (stmts: D1PreparedStatement[]) => {
        batchCalls += 1;
        return baseD1.batch(stmts);
      },
    } as unknown as D1Database;

    const notif = await loadCommentNotificationBatch(countingD1, [2]);
    expect(batchCalls).toBe(1);
    expect(notif.rows).toHaveLength(1);
    expect(notif.titlesByEntry.get(1)).toEqual([
      { locale: "zh-CN", title: "你好世界" },
      { locale: "en", title: "Hello World" },
    ]);
  });

  test("friends: expression order, rank_key seek, health covering seek, avatar covering seek, and user_id seek", () => {
    const sqlite = setupMigratedDb();
    seedBaseline(sqlite);

    const publicList = explain(
      sqlite,
      `SELECT id, name FROM friends WHERE status = 'approved' ORDER BY ${FRIENDS_ORDER_BY}`,
    );
    expect(publicList).toContain("friends_status_display_order_idx");
    expect(publicList).not.toContain("TEMP B-TREE");

    const appendSeek = explain(sqlite, NEXT_APPEND_RANK_KEY_SQL);
    expect(appendSeek).toContain("friends_rank_key_nonempty_idx");
    expect(appendSeek).not.toContain("TEMP B-TREE");

    const healthSeek = explain(
      sqlite,
      "SELECT id, site_url FROM friends WHERE status = 'approved' ORDER BY last_checked_at ASC LIMIT 20",
    );
    expect(healthSeek).toContain("COVERING INDEX friends_status_health_idx");
    expect(healthSeek).not.toContain("TEMP B-TREE");

    const avatarSeek = explain(
      sqlite,
      "SELECT DISTINCT avatar_url FROM friends WHERE avatar_url != '' AND avatar_url IN (?, ?)",
      "/blob/a.png",
      "/blob/b.png",
    );
    expect(avatarSeek).toContain("COVERING INDEX friends_avatar_url_idx");

    const userSeek = explain(sqlite, "SELECT id FROM friends WHERE user_id = ?", 1);
    expect(userSeek).toContain("friends_user_id_idx");
  });

  test("friends: reorderFriend uses 3-row PK seek fast-path when both beforeId and afterId are supplied", async () => {
    const sqlite = setupMigratedDb();
    seedBaseline(sqlite);

    const baseD1 = createSqliteD1Mock(sqlite);
    const seenSql: string[] = [];
    const spyingD1 = {
      ...baseD1,
      prepare(sql: string) {
        seenSql.push(sql);
        return baseD1.prepare(sql);
      },
      batch: (stmts: D1PreparedStatement[]) => baseD1.batch(stmts),
    } as unknown as D1Database;

    const res = await reorderFriend(spyingD1, { id: 3, beforeId: 1, afterId: 2 });
    expect(res.ok).toBe(true);
    expect(res.rebalanced).toBe(false);
    expect(seenSql.some((s) => s.includes("WHERE id IN (?, ?, ?)"))).toBe(true);
    expect(seenSql.some((s) => s.includes("ORDER BY (rank_key = '')"))).toBe(false);
    expect(res.rankKey > "a0" && res.rankKey < "a2").toBe(true);
  });

  test("moments: author_id FK seek hits moments_author_id_idx", () => {
    const sqlite = setupMigratedDb();
    seedBaseline(sqlite);

    const authorSeek = explain(sqlite, "SELECT id FROM moments WHERE author_id = ?", 1);
    expect(authorSeek).toContain("moments_author_id_idx");
  });

  test("importer: keyset moments export and entry_translations chunk order use indexes without temp B-tree", () => {
    const sqlite = setupMigratedDb();
    seedBaseline(sqlite);

    const momentsKeyset = explain(
      sqlite,
      "SELECT id, author_id, content_md FROM moments WHERE id > ? ORDER BY id ASC LIMIT 100",
      0,
    );
    expect(momentsKeyset).toContain("INTEGER PRIMARY KEY (rowid>?)");
    expect(momentsKeyset).not.toContain("TEMP B-TREE");

    const trOrder = explain(
      sqlite,
      "SELECT id, entry_id, locale, title FROM entry_translations WHERE entry_id IN (?, ?) ORDER BY entry_id ASC, sort_order ASC, id ASC",
      1,
      2,
    );
    expect(trOrder).toContain("entry_translations_entry_order_idx");
    expect(trOrder).not.toContain("TEMP B-TREE");
  });
});
