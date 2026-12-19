import { Database } from "bun:sqlite";
import { describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createApiApp, type RinEnv } from "@openrin/server";
import { ref } from "vue";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import { TEST_BUILTIN_PLUGINS } from "../../../../tests/server/test-plugins.ts";
import { friendsApi } from "../admin/api.ts";
import {
  computeFriendPage,
  parseTargetFriendPosition,
  useFriendsReorder,
} from "../admin/use-friends-reorder.ts";
import { fetchFriendsPageFast } from "../server/fast-reader.ts";
import { reorderFriend, resolveNextAppendRankKey } from "../server/friends-reorder.ts";

function setupFriendsDb(includeRankKeyMigration = true) {
  const sqlite = new Database(":memory:");
  sqlite.exec(
    readFileSync(resolve(import.meta.dir, "../../../../migrations/0000_init.sql"), "utf8"),
  );
  sqlite.exec(
    readFileSync(
      resolve(import.meta.dir, "../../../../migrations/0005_media_variants.sql"),
      "utf8",
    ),
  );
  if (includeRankKeyMigration) {
    sqlite.exec(
      readFileSync(
        resolve(import.meta.dir, "../../../../migrations/0010_friends_rank_key.sql"),
        "utf8",
      ),
    );
  }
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

  test("falls back to sort_order reordering when rank_key column is missing (#666)", async () => {
    const { sqlite, d1 } = setupFriendsDb(false);
    const now = "2026-12-19T00:00:00.000Z";
    sqlite
      .prepare(
        "INSERT INTO friends (id, name, description, avatar_url, site_url, status, sort_order, created_at, updated_at) VALUES (1, 'Alpha', '', '/blob/a.png', 'https://a.example', 'approved', 0, ?, ?), (2, 'Beta', '', '/blob/b.png', 'https://b.example', 'approved', 1, ?, ?), (3, 'Gamma', '', '/blob/c.png', 'https://c.example', 'approved', 2, ?, ?)",
      )
      .run(now, now, now, now, now, now);

    // Move Gamma (3) to top (before Alpha)
    const topRes = await reorderFriend(d1, { id: 3, beforeId: null, afterId: 1 });
    expect(topRes.ok).toBe(true);
    expect(topRes.rankKey).toBe("");
    expect(topRes.rebalanced).toBe(true);

    const afterTop = await fetchFriendsPageFast(d1);
    expect(afterTop.friends.map((f) => f.name)).toEqual(["Gamma", "Alpha", "Beta"]);

    // Move Gamma (3) to bottom (after Beta)
    const bottomRes = await reorderFriend(d1, { id: 3, beforeId: 2, afterId: null });
    expect(bottomRes.ok).toBe(true);
    const afterBottom = await fetchFriendsPageFast(d1);
    expect(afterBottom.friends.map((f) => f.name)).toEqual(["Alpha", "Beta", "Gamma"]);

    // Validation still holds on legacy schema
    await expect(reorderFriend(d1, { id: 999, beforeId: null, afterId: 1 })).rejects.toThrow();
    await expect(reorderFriend(d1, { id: 1, beforeId: 999, afterId: null })).rejects.toThrow();
  });
});

describe("friends admin cross-page move & drag-leave guards (#666)", () => {
  test("computeFriendPage and parseTargetFriendPosition handle boundaries cleanly", () => {
    expect(computeFriendPage(0, 20)).toBe(1);
    expect(computeFriendPage(19, 20)).toBe(1);
    expect(computeFriendPage(20, 20)).toBe(2);
    expect(computeFriendPage(41, 20)).toBe(3);

    expect(parseTargetFriendPosition("1", 25)).toBe(1);
    expect(parseTargetFriendPosition(" 25 ", 25)).toBe(25);
    expect(parseTargetFriendPosition("0", 25)).toBeNull();
    expect(parseTargetFriendPosition("26", 25)).toBeNull();
    expect(parseTargetFriendPosition("-3", 25)).toBeNull();
    expect(parseTargetFriendPosition("2.5", 25)).toBeNull();
    expect(parseTargetFriendPosition("abc", 25)).toBeNull();
    expect(parseTargetFriendPosition("", 25)).toBeNull();
  });

  test("moveFriend supports cross-page index moves and ignores internal dragleave events", async () => {
    const friends = Array.from({ length: 25 }, (_, i) => ({
      id: i + 1,
      name: `Friend ${i + 1}`,
      description: "",
      avatarUrl: `/blob/${i + 1}.png`,
      siteUrl: `https://f${i + 1}.example`,
      rssUrl: null,
      status: "approved" as const,
      healthStatus: "unknown" as const,
      lastCheckedAt: null,
      sortOrder: i,
      rankKey: `a${String(i).padStart(2, "0")}`,
      createdAt: "2026-12-19T00:00:00.000Z",
    }));

    const items = ref(friends);
    const selecting = ref(false);
    const calls: Array<{ id: number; beforeId: number | null; afterId: number | null }> = [];
    const origReorder = friendsApi.reorderFriend;
    const origPatch = friendsApi.patchFriendsOrderCache;
    friendsApi.reorderFriend = mock(async (input) => {
      calls.push(input);
      return { ok: true, id: input.id, rankKey: "a00V", rebalanced: false, cacheEpoch: 2 };
    });
    friendsApi.patchFriendsOrderCache = mock(() => {});

    try {
      const reorder = useFriendsReorder({
        t: ((key: string) => key) as unknown as Parameters<typeof useFriendsReorder>[0]["t"],
        items,
        selecting,
      });

      // Move page-2 item (#25, index 24) to top (index 0)
      const movedTop = await reorder.moveFriend(24, 0);
      expect(movedTop).toBe(true);
      expect(items.value[0]?.id).toBe(25);
      expect(calls[0]).toEqual({ id: 25, beforeId: null, afterId: 1 });

      // Move top item (#25, index 0) to bottom (index 24)
      const movedBottom = await reorder.moveFriend(0, 24);
      expect(movedBottom).toBe(true);
      expect(items.value[24]?.id).toBe(25);
      expect(calls[1]).toEqual({ id: 25, beforeId: 24, afterId: null });

      // Move page-2 item (#22, index 21) to page-1 position #4 (index 3)
      const movedMid = await reorder.moveFriend(21, 3);
      expect(movedMid).toBe(true);
      expect(items.value[3]?.id).toBe(22);
      expect(calls[2]).toEqual({ id: 22, beforeId: 3, afterId: 4 });

      // Verify onDragLeave keeps highlight when moving into a child element
      reorder.dragOverId.value = 5;
      const childNode = {} as Node;
      const cardEl = {
        contains: (node: Node | null) => node === childNode,
      } as unknown as HTMLElement;
      reorder.onDragLeave(5, {
        currentTarget: cardEl,
        relatedTarget: childNode,
      } as unknown as DragEvent);
      expect(reorder.dragOverId.value).toBe(5);

      // Verify onDragLeave clears highlight when actually leaving the card
      reorder.onDragLeave(5, {
        currentTarget: cardEl,
        relatedTarget: {} as Node,
      } as unknown as DragEvent);
      expect(reorder.dragOverId.value).toBeNull();
    } finally {
      friendsApi.reorderFriend = origReorder;
      friendsApi.patchFriendsOrderCache = origPatch;
    }
  });
});
