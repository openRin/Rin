import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createApiApp, type RinEnv } from "@openrin/server";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import { TEST_BUILTIN_PLUGINS } from "../../../../tests/server/test-plugins.ts";
import { fetchFriendsPageFast } from "../server/fast-reader.ts";
import { reorderFriend, resolveNextAppendRankKey } from "../server/friends-reorder.ts";

function setupFriendsDb() {
  const sqlite = new Database(":memory:");
  sqlite.exec(
    readFileSync(resolve(import.meta.dir, "../../../../migrations/0000_init.sql"), "utf8"),
  );
  sqlite.exec(
    readFileSync(
      resolve(import.meta.dir, "../../../../migrations/0010_friends_rank_key.sql"),
      "utf8",
    ),
  );
  const d1 = createSqliteD1Mock(sqlite);
  return { sqlite, d1 };
}

describe("friends fractional-indexing reorder & fast-reader ordering (#610)", () => {
  test("lazily backfills legacy empty rank_keys, then performs O(1) single-row updates and preserves order in fetchFriendsPageFast", async () => {
    const { sqlite, d1 } = setupFriendsDb();
    const now = "2026-12-18T00:00:00.000Z";
    sqlite
      .prepare(
        "INSERT INTO friends (id, name, description, avatar_url, site_url, status, sort_order, created_at, updated_at) VALUES (1, 'Alpha', '', '/blob/a.png', 'https://a.example', 'approved', 0, ?, ?), (2, 'Beta', '', '/blob/b.png', 'https://b.example', 'approved', 1, ?, ?), (3, 'Gamma', '', '/blob/c.png', 'https://c.example', 'approved', 2, ?, ?)",
      )
      .run(now, now, now, now, now, now);

    // 1. Initial reorder lazily backfills empty rank_key values and moves Gamma (3) before Alpha (1)
    const first = await reorderFriend(d1, { id: 3, beforeId: null, afterId: 1 });
    expect(first.ok).toBe(true);
    expect(first.rebalanced).toBe(true);
    expect(first.rankKey.length).toBeGreaterThan(0);

    const afterFirst = await fetchFriendsPageFast(d1);
    expect(afterFirst.friends.map((f) => f.name)).toEqual(["Gamma", "Alpha", "Beta"]);

    // 2. Subsequent reorder performs an O(1) single-row write (rebalanced: false)
    const keysBefore = sqlite
      .prepare("SELECT id, rank_key FROM friends ORDER BY id ASC")
      .all() as Array<{ id: number; rank_key: string }>;

    const second = await reorderFriend(d1, { id: 2, beforeId: 3, afterId: 1 });
    expect(second.ok).toBe(true);
    expect(second.rebalanced).toBe(false);

    const keysAfter = sqlite
      .prepare("SELECT id, rank_key FROM friends ORDER BY id ASC")
      .all() as Array<{ id: number; rank_key: string }>;
    // Only friend #2's rank_key changed
    expect(keysAfter.find((r) => r.id === 1)?.rank_key).toBe(
      keysBefore.find((r) => r.id === 1)?.rank_key,
    );
    expect(keysAfter.find((r) => r.id === 3)?.rank_key).toBe(
      keysBefore.find((r) => r.id === 3)?.rank_key,
    );
    expect(keysAfter.find((r) => r.id === 2)?.rank_key).toBe(second.rankKey);

    const afterSecond = await fetchFriendsPageFast(d1);
    expect(afterSecond.friends.map((f) => f.name)).toEqual(["Gamma", "Beta", "Alpha"]);

    // 3. New friend append gets a rank_key strictly after the current last friend
    const appendKey = await resolveNextAppendRankKey(d1);
    expect(appendKey).not.toBeNull();
    expect(appendKey! > (keysAfter.find((r) => r.id === 1)?.rank_key ?? "")).toBe(true);

    // 4. Rejects invalid self-reference
    await expect(reorderFriend(d1, { id: 2, beforeId: 2, afterId: null })).rejects.toThrow();
  });

  test("triggers clean rebalance when computed fractional key length exceeds 32 chars", async () => {
    const { sqlite, d1 } = setupFriendsDb();
    const now = "2026-12-18T00:00:00.000Z";
    const deepLow = `a0${"0".repeat(30)}1`;
    const deepHigh = `a0${"0".repeat(30)}2`;
    sqlite
      .prepare(
        "INSERT INTO friends (id, name, description, avatar_url, site_url, status, sort_order, rank_key, created_at, updated_at) VALUES (1, 'A', '', '/blob/a.png', 'https://a.example', 'approved', 0, ?, ?, ?), (2, 'B', '', '/blob/b.png', 'https://b.example', 'approved', 0, ?, ?, ?), (3, 'C', '', '/blob/c.png', 'https://c.example', 'approved', 0, 'a1', ?, ?)",
      )
      .run(deepLow, now, now, deepHigh, now, now, now, now);

    const res = await reorderFriend(d1, { id: 3, beforeId: 1, afterId: 2 });
    expect(res.ok).toBe(true);
    expect(res.rebalanced).toBe(true);
    expect(res.rankKey.length).toBeLessThanOrEqual(4);

    const ordered = await fetchFriendsPageFast(d1);
    expect(ordered.friends.map((f) => f.name)).toEqual(["A", "C", "B"]);
  });

  test("POST /v1/admin/friends/reorder updates rank_key with friends cache scope and returns updated list order", async () => {
    const { sqlite, d1 } = setupFriendsDb();
    const env: RinEnv = { DB: d1 };
    const api = createApiApp({ plugins: TEST_BUILTIN_PLUGINS });
    const req = (path: string, init?: RequestInit) =>
      api.fetch(new Request(`https://rin.example${path}`, init), env);

    const setup = await req("/v1/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "admin",
        password: "password123",
        displayName: "Admin",
        siteName: "Rin",
        siteDescription: "Blog",
        defaultLocale: "en",
        mode: "cookie",
      }),
    });
    expect(setup.status).toBe(201);
    const cookie = setup.headers.get("set-cookie")?.split(";")[0] ?? "";
    const headers = { "Content-Type": "application/json", Cookie: cookie };

    const created: number[] = [];
    for (const name of ["One", "Two", "Three"]) {
      const r = await req("/v1/admin/friends", {
        method: "POST",
        headers,
        body: JSON.stringify({
          name,
          siteUrl: `https://${name.toLowerCase()}.example`,
          avatarUrl: `/blob/${name.toLowerCase()}.png`,
          status: "approved",
        }),
      });
      expect(r.status).toBe(201);
      const body = (await r.json()) as { friend: { id: number } };
      created.push(body.friend.id);
    }

    const reorderRes = await req("/v1/admin/friends/reorder", {
      method: "POST",
      headers,
      body: JSON.stringify({ id: created[2], beforeId: null, afterId: created[0] }),
    });
    expect(reorderRes.status).toBe(200);
    expect(reorderRes.headers.get("X-Rin-Cache-Scope")).toBe("friends");
    const reorderBody = (await reorderRes.json()) as {
      ok: boolean;
      rebalanced: boolean;
      rankKey: string;
    };
    expect(reorderBody.ok).toBe(true);
    expect(reorderBody.rebalanced).toBe(false);

    const listRes = await req("/v1/admin/friends", { headers });
    const listBody = (await listRes.json()) as { items: Array<{ name: string }> };
    expect(listBody.items.map((f) => f.name)).toEqual(["Three", "One", "Two"]);
    expect(sqlite.prepare("SELECT COUNT(*) AS c FROM friends").get()).toEqual({ c: 3 });
  });
});
