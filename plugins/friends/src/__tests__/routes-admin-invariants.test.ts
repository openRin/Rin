import { Database } from "bun:sqlite";
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Router } from "@openrin/contracts/router";
import type { PluginRuntimeContext } from "@openrin/plugin-kernel/server";
import type { ServerEnv } from "@openrin/server";
import { handleAppError } from "@openrin/server/errors";
import * as taskQueueMod from "@openrin/server/task-queue";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import * as avatarOpsMod from "../server/friends-avatar-ops.ts";
import * as friendsAvatarsMod from "../server/friends-avatars.ts";
import * as friendsHealthMod from "../server/friends-health.ts";
import * as friendsRecompressMod from "../server/friends-recompress.ts";
import * as friendsReorderMod from "../server/friends-reorder.ts";
import { createAdminFriendsRoutes } from "../server/routes-admin.ts";

type FriendStatusKind = "approved" | "pending" | "rejected";
type UserOverride = { id: number; role: string; status: string } | null;

interface SeedFriend {
  id?: number;
  name?: string;
  description?: string;
  avatarUrl?: string;
  siteUrl?: string;
  rssUrl?: string | null;
  status?: FriendStatusKind;
  sortOrder?: number;
  rankKey?: string;
  createdAt?: string;
}

interface FixtureOptions {
  user?: UserOverride;
  withQueue?: boolean;
  withMediaRefsTable?: boolean;
  emit?: PluginRuntimeContext["emit"];
}

const BASE = "/v1/admin/friends";
const emitStub = {
  parallel: async () => {},
  serial: async () => {},
  bail: async () => undefined,
} as unknown as PluginRuntimeContext["emit"];

const activeSpies: Array<{ mockRestore: () => void }> = [];
const openDbs: Database[] = [];

function trackSpy<T extends { mockRestore: () => void }>(spy: T): T {
  activeSpies.push(spy);
  return spy;
}

afterEach(() => {
  for (const spy of activeSpies.splice(0)) {
    spy.mockRestore();
  }
  for (const db of openDbs.splice(0)) {
    db.close();
  }
});

function setupFixture(opts: FixtureOptions = {}) {
  const sqlite = new Database(":memory:");
  openDbs.push(sqlite);
  for (const file of [
    "../../../../migrations/0000_init.sql",
    "../../../../migrations/0010_friends_rank_key.sql",
  ]) {
    sqlite.exec(readFileSync(resolve(import.meta.dir, file), "utf8"));
  }
  if (opts.withMediaRefsTable !== false) {
    sqlite.exec(`CREATE TABLE IF NOT EXISTS media_references (
      media_key TEXT NOT NULL,
      ref_kind TEXT NOT NULL,
      ref_id INTEGER NOT NULL DEFAULT 0,
      ref_label TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (media_key, ref_kind, ref_id)
    )`);
  }
  sqlite
    .prepare(
      "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES ('cache.epoch', '1', 0, ?)",
    )
    .run(new Date().toISOString());

  const sqlByStmt = new Map<unknown, string>();
  const paramsByStmt = new Map<unknown, unknown[]>();
  const preparedSqls: string[] = [];
  const dbBatchSqls: string[][] = [];
  const rawBatchSqls: string[][] = [];
  const rawBatchStmts: D1PreparedStatement[][] = [];
  let dbTouches = 0;

  function instrument(d1: D1Database, onBatch?: (stmts: D1PreparedStatement[]) => void) {
    const origPrepare = d1.prepare.bind(d1);
    const origBatch = d1.batch.bind(d1);
    d1.prepare = ((sql: string) => {
      dbTouches += 1;
      preparedSqls.push(sql);
      const stmt = origPrepare(sql);
      sqlByStmt.set(stmt, sql);
      const origBind = stmt.bind.bind(stmt);
      stmt.bind = (...values: unknown[]) => {
        paramsByStmt.set(stmt, values);
        return origBind(...values);
      };
      return stmt;
    }) as typeof d1.prepare;
    d1.batch = (async (stmts: D1PreparedStatement[]) => {
      dbTouches += 1;
      onBatch?.(stmts);
      return origBatch(stmts);
    }) as typeof d1.batch;
    return d1;
  }

  const db = instrument(createSqliteD1Mock(sqlite) as unknown as D1Database, (stmts) => {
    dbBatchSqls.push(stmts.map((s) => sqlByStmt.get(s) ?? ""));
  });
  const rawDb = instrument(createSqliteD1Mock(sqlite) as unknown as D1Database, (stmts) => {
    rawBatchSqls.push(stmts.map((s) => sqlByStmt.get(s) ?? ""));
    rawBatchStmts.push(stmts);
  });
  const touchProbe = () => dbTouches;

  const user = opts.user === undefined ? { id: 42, role: "admin", status: "active" } : opts.user;
  const emit = opts.emit ?? emitStub;
  const queueSent: unknown[] = [];
  const queueBinding = {
    send: async (msg: unknown) => {
      queueSent.push(msg);
    },
    sendBatch: async (batch: Array<{ body: unknown }>) => {
      for (const item of batch) queueSent.push(item.body);
    },
  };
  const env = {
    DB: db,
    ...(opts.withQueue ? { TASK_QUEUE: queueBinding } : {}),
  };

  const app = new Router<ServerEnv>();
  app.onError(handleAppError);
  app.use("*", async (c, next) => {
    c.set("db" as never, db as never);
    c.set("rawDb" as never, rawDb as never);
    if (user) c.set("user" as never, user as never);
    await next();
  });
  app.route(BASE, createAdminFriendsRoutes(emit));

  const execCtx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
  const req = (path: string, init?: RequestInit, origin = "https://rin.example") =>
    app.fetch(new Request(`${origin}${BASE}${path}`, init), env as never, execCtx);

  const seedFriend = (s: SeedFriend = {}): number => {
    const row: Record<string, string | number | null> = {
      name: s.name ?? "Friend",
      description: s.description ?? "",
      avatar_url: s.avatarUrl ?? "https://cdn.example.com/default.png",
      site_url: s.siteUrl ?? "https://friend.example/",
      rss_url: s.rssUrl ?? null,
      status: s.status ?? "pending",
      sort_order: s.sortOrder ?? 0,
      health_status: "unknown",
      created_at: s.createdAt ?? new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    if (s.id !== undefined) row.id = s.id;
    if (s.rankKey !== undefined) row.rank_key = s.rankKey;
    const cols = Object.keys(row);
    sqlite
      .prepare(
        `INSERT INTO friends (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`,
      )
      .run(...cols.map((c) => row[c] ?? null));
    if (s.id !== undefined) return s.id;
    const info = sqlite.prepare("SELECT last_insert_rowid() AS id").get() as { id: number };
    return Number(info.id);
  };

  const readEpoch = () => {
    const row = sqlite
      .prepare("SELECT value_json FROM site_settings WHERE key = 'cache.epoch'")
      .get() as { value_json: string } | null;
    return Number(row?.value_json ?? 0);
  };

  const readFriend = (id: number) =>
    sqlite.prepare("SELECT * FROM friends WHERE id = ?").get(id) as Record<string, unknown> | null;

  const dropRankKey = () => {
    sqlite.exec("DROP INDEX IF EXISTS friends_status_rank_idx");
    sqlite.exec("ALTER TABLE friends DROP COLUMN rank_key");
  };

  const insertMediaAsset = (url: string, key = `key-${Math.random()}`) => {
    sqlite
      .prepare(
        "INSERT INTO media_assets (key, url, mime_type, size_bytes, storage_backend, created_at) VALUES (?, ?, 'image/png', 128, 'r2', ?)",
      )
      .run(key, url, new Date().toISOString());
  };

  return {
    sqlite,
    db,
    rawDb,
    env,
    emit,
    req,
    seedFriend,
    readEpoch,
    readFriend,
    dropRankKey,
    insertMediaAsset,
    preparedSqls,
    dbBatchSqls,
    rawBatchSqls,
    rawBatchStmts,
    paramsByStmt,
    queueSent,
    touchProbe,
  };
}

function jsonInit(method: string, body?: unknown): RequestInit {
  const init: RequestInit = { method };
  if (body !== undefined) {
    init.headers = { "Content-Type": "application/json" };
    init.body = typeof body === "string" ? body : JSON.stringify(body);
  }
  return init;
}

const validCreate = {
  name: "Example",
  description: "A friend",
  avatarUrl: "https://cdn.example.com/avatar.png",
  siteUrl: "https://example.com",
};

describe("createAdminFriendsRoutes invariants: RBAC", () => {
  test("unauthenticated (401) and role='user' (403) are rejected on all 9 routes before touching DB", async () => {
    const endpoints: Array<{ method: string; path: string; body?: unknown }> = [
      { method: "GET", path: "/" },
      { method: "POST", path: "/", body: validCreate },
      { method: "POST", path: "/check-health" },
      { method: "POST", path: "/reorder", body: { id: 1 } },
      { method: "POST", path: "/batch", body: { ids: [1], action: "approve" } },
      { method: "POST", path: "/localize-avatars", body: { ids: [1] } },
      { method: "POST", path: "/recompress-avatars", body: { ids: [1] } },
      { method: "PATCH", path: "/1", body: { name: "Nope" } },
      { method: "DELETE", path: "/1" },
    ];

    for (const ep of endpoints) {
      const unauth = setupFixture({ user: null });
      const unauthRes = await unauth.req(ep.path, jsonInit(ep.method, ep.body));
      expect(unauthRes.status, `${ep.method} ${ep.path} unauthenticated`).toBe(401);
      expect(unauth.touchProbe()).toBe(0);

      const nonAdmin = setupFixture({ user: { id: 7, role: "user", status: "active" } });
      nonAdmin.seedFriend({ id: 1 });
      const beforeTouches = nonAdmin.touchProbe();
      const forbiddenRes = await nonAdmin.req(ep.path, jsonInit(ep.method, ep.body));
      expect(forbiddenRes.status, `${ep.method} ${ep.path} role=user`).toBe(403);
      expect(nonAdmin.touchProbe()).toBe(beforeTouches);
      expect(nonAdmin.readFriend(1)).not.toBeNull();
    }
  });
});

describe("createAdminFriendsRoutes invariants: GET /", () => {
  test("filters by approved/pending/rejected status and ignores invalid status", async () => {
    const f = setupFixture();
    f.seedFriend({ id: 1, status: "approved", rankKey: "a0" });
    f.seedFriend({ id: 2, status: "pending", rankKey: "b0" });
    f.seedFriend({ id: 3, status: "rejected", rankKey: "c0" });
    f.seedFriend({ id: 4, status: "approved", rankKey: "d0" });

    for (const status of ["approved", "pending", "rejected"]) {
      const res = await f.req(`/?status=${status}`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        items: Array<{ id: number; status: string }>;
        total: number;
      };
      expect(body.total).toBe(status === "approved" ? 2 : 1);
      expect(body.items.every((item) => item.status === status)).toBe(true);
    }

    const invalid = (await (await f.req("/?status=bogus")).json()) as {
      items: unknown[];
      total: number;
    };
    expect(invalid.total).toBe(4);
    expect(invalid.items).toHaveLength(4);
  });

  test("orders by FRIENDS_ORDER_BY in one batch RTT, unpaginated by default, supports limit/offset and clamps maxLimit 100", async () => {
    const f = setupFixture();
    const orderBy = friendsReorderMod.FRIENDS_ORDER_BY;
    expect(orderBy).toContain("rank_key");

    for (let i = 1; i <= 105; i++) {
      f.seedFriend({
        id: i,
        status: i % 3 === 0 ? "approved" : i % 3 === 1 ? "pending" : "rejected",
        sortOrder: 200 - i,
        rankKey: i % 10 === 0 ? "" : `k${String(i).padStart(3, "0")}`,
        createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
      });
    }
    const expectedOrder = (
      f.sqlite.prepare(`SELECT id FROM friends ORDER BY ${orderBy}`).all() as Array<{ id: number }>
    ).map((r) => r.id);
    const expectedLegacyOrder = (
      f.sqlite
        .prepare(`SELECT id FROM friends ORDER BY ${friendsReorderMod.FRIENDS_LEGACY_ORDER_BY}`)
        .all() as Array<{ id: number }>
    ).map((r) => r.id);
    expect(expectedOrder).not.toEqual(expectedLegacyOrder);

    const unpagedRes = await f.req("/");
    expect(unpagedRes.status).toBe(200);
    const unpaged = (await unpagedRes.json()) as { items: Array<{ id: number }>; total: number };
    expect(unpaged.total).toBe(105);
    expect(unpaged.items.map((r) => r.id)).toEqual(expectedOrder);
    expect(f.dbBatchSqls).toHaveLength(1);
    expect(f.dbBatchSqls[0]).toHaveLength(2);
    expect(f.dbBatchSqls[0]?.[0]).toContain("SELECT COUNT(*) AS total FROM friends");
    expect(f.dbBatchSqls[0]?.[1]).toContain(`ORDER BY ${orderBy}`);
    expect(f.dbBatchSqls[0]?.[1]).not.toContain("LIMIT");

    f.dbBatchSqls.length = 0;
    const limited = (await (await f.req("/?limit=10&offset=15")).json()) as {
      items: Array<{ id: number }>;
      total: number;
    };
    expect(limited.items.map((r) => r.id)).toEqual(expectedOrder.slice(15, 25));
    expect(limited.total).toBe(105);
    expect(f.dbBatchSqls).toHaveLength(1);
    expect(f.dbBatchSqls[0]?.[1]).toContain("LIMIT ? OFFSET ?");

    const clamped = (await (await f.req("/?limit=500")).json()) as {
      items: unknown[];
      total: number;
    };
    expect(clamped.items).toHaveLength(100);
    expect(clamped.total).toBe(105);

    const defaultPaged = (await (await f.req("/?offset=0")).json()) as { items: unknown[] };
    expect(defaultPaged.items).toHaveLength(20);

    const pageOnly = (await (await f.req("/?page=2")).json()) as { items: unknown[] };
    expect(pageOnly.items).toHaveLength(105);
    const pageWithLimit = (await (await f.req("/?page=2&limit=5")).json()) as {
      items: Array<{ id: number }>;
    };
    expect(pageWithLimit.items.map((r) => r.id)).toEqual(expectedOrder.slice(0, 5));
  });

  test("falls back to FRIENDS_LEGACY_ORDER_BY after DROP COLUMN rank_key and omits rankKey in DTO", async () => {
    const f = setupFixture();
    f.seedFriend({ id: 1, sortOrder: 3, createdAt: "2026-01-01T00:00:00.000Z" });
    f.seedFriend({ id: 2, sortOrder: 1, createdAt: "2026-01-02T00:00:00.000Z" });
    f.seedFriend({ id: 3, sortOrder: 2, createdAt: "2026-01-03T00:00:00.000Z" });
    f.seedFriend({ id: 4, sortOrder: 1, createdAt: "2026-01-04T00:00:00.000Z" });
    f.dropRankKey();

    f.dbBatchSqls.length = 0;
    const res = await f.req("/");
    expect(res.status).toBe(200);
    const all = (await res.json()) as {
      items: Array<Record<string, unknown>>;
      total: number;
    };
    expect(all.total).toBe(4);
    expect(all.items.map((r) => r.id)).toEqual([4, 2, 3, 1]);
    for (const item of all.items) expect("rankKey" in item).toBe(false);

    expect(f.dbBatchSqls).toHaveLength(2);
    const lastTwoBatches = f.dbBatchSqls;
    expect(lastTwoBatches[0]?.[1]).toContain(friendsReorderMod.FRIENDS_ORDER_BY);
    expect(lastTwoBatches[1]?.[1]).toContain(friendsReorderMod.FRIENDS_LEGACY_ORDER_BY);
    expect(lastTwoBatches[1]?.[1]).not.toContain("rank_key");
  });

  test("rethrows non-rank-key DB errors as 500 without legacy retry", async () => {
    const f = setupFixture();
    f.seedFriend({ id: 1, status: "approved" });
    let batchCalls = 0;
    f.db.batch = (async () => {
      batchCalls += 1;
      throw new Error("D1_ERROR: database is locked");
    }) as typeof f.db.batch;

    const res = await f.req("/");
    expect(res.status).toBe(500);
    expect(batchCalls).toBe(1);
  });
});

describe("createAdminFriendsRoutes invariants: POST /", () => {
  test("rejects invalid payload, siteUrl, avatarUrl, and rssUrl with 400", async () => {
    const f = setupFixture();
    const badBodies: unknown[] = [
      {},
      { ...validCreate, name: "" },
      { ...validCreate, name: "x".repeat(81) },
      { ...validCreate, status: "unknown" },
      { ...validCreate, siteUrl: "javascript:alert(1)" },
      { ...validCreate, siteUrl: "ftp://example.com/feed" },
      { ...validCreate, avatarUrl: "not-a-url" },
      { ...validCreate, avatarUrl: "javascript:alert(1)" },
      { ...validCreate, avatarUrl: "//evil.com/a.png" },
      { ...validCreate, avatarUrl: "/bad\\a.png" },
      { ...validCreate, rssUrl: "not-a-url" },
      { ...validCreate, rssUrl: "ftp://example.com/rss.xml" },
      { ...validCreate, rssUrl: "javascript:alert(1)" },
      "{broken json",
    ];
    for (const body of badBodies) {
      const res = await f.req("/", jsonInit("POST", body));
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    const count = f.sqlite.prepare("SELECT COUNT(*) AS c FROM friends").get() as { c: number };
    expect(count.c).toBe(0);
    expect(f.readEpoch()).toBe(1);
  });

  test("normalizes rssUrl omitted/empty/whitespace to null, trims valid URL", async () => {
    const f = setupFixture();
    const cases: Array<{ input: Record<string, unknown>; expected: string | null }> = [
      { input: {}, expected: null },
      { input: { rssUrl: "" }, expected: null },
      { input: { rssUrl: "   " }, expected: null },
      { input: { rssUrl: null }, expected: null },
      {
        input: { rssUrl: "  https://example.com/feed.xml  " },
        expected: "https://example.com/feed.xml",
      },
    ];
    for (const tc of cases) {
      const res = await f.req(
        "/",
        jsonInit("POST", { ...validCreate, ...tc.input, status: "pending" }),
      );
      expect(res.status).toBe(201);
      const body = (await res.json()) as { friend: { id: number; rssUrl: string | null } };
      expect(body.friend.rssUrl).toBe(tc.expected);
      expect(f.readFriend(body.friend.id)?.rss_url).toBe(tc.expected);
    }
  });

  test("approved creation returns 201 and bumps cache.epoch; pending/rejected return cacheEpoch 0 without bump", async () => {
    const f = setupFixture();
    const approved = await f.req("/", jsonInit("POST", { ...validCreate, status: "approved" }));
    expect(approved.status).toBe(201);
    const approvedBody = (await approved.json()) as { friend: { id: number }; cacheEpoch: number };
    expect(approvedBody.cacheEpoch).toBe(2);
    expect(f.readEpoch()).toBe(2);

    const defaultStatus = await f.req("/", jsonInit("POST", validCreate));
    expect(defaultStatus.status).toBe(201);
    expect(((await defaultStatus.json()) as { friend: { status: string } }).friend.status).toBe(
      "approved",
    );
    expect(f.readEpoch()).toBe(3);

    for (const status of ["pending", "rejected"] as const) {
      const res = await f.req("/", jsonInit("POST", { ...validCreate, status }));
      expect(res.status).toBe(201);
      const body = (await res.json()) as { friend: { status: string }; cacheEpoch: number };
      expect(body.friend.status).toBe(status);
      expect(body.cacheEpoch).toBe(0);
      expect(f.readEpoch()).toBe(3);
    }
  });

  test("legacy schema without rank_key inserts cleanly when resolveNextAppendRankKey yields null", async () => {
    const f = setupFixture();
    f.dropRankKey();
    const res = await f.req("/", jsonInit("POST", { ...validCreate, status: "approved" }));
    expect(res.status).toBe(201);
    const body = (await res.json()) as { friend: { id: number; name: string }; cacheEpoch: number };
    expect(body.friend.name).toBe(validCreate.name);
    expect("rankKey" in body.friend).toBe(false);
    expect(body.cacheEpoch).toBe(2);
    expect(f.readFriend(body.friend.id)?.rank_key).toBeUndefined();
  });

  test("local avatar syncs ref without querying media_assets even when media_assets table is absent", async () => {
    const syncSpy = trackSpy(
      spyOn(avatarOpsMod, "syncFriendAvatarRef").mockImplementation(() => undefined as never),
    );
    const f = setupFixture();
    f.insertMediaAsset("/blob/friends/local.png");
    const res = await f.req(
      "/",
      jsonInit("POST", { ...validCreate, avatarUrl: "/blob/friends/local.png", status: "pending" }),
    );
    expect(res.status).toBe(201);
    const body = (await res.json()) as { friend: { id: number; name: string } };
    expect(syncSpy).toHaveBeenCalledTimes(1);
    expect(syncSpy.mock.calls[0]).toEqual([
      f.rawDb,
      emitStub,
      body.friend.id,
      body.friend.name,
      "/blob/friends/local.png",
    ]);
    expect(f.preparedSqls.some((sql) => sql.includes("FROM media_assets"))).toBe(false);

    f.sqlite.exec("DROP TABLE media_assets");
    const res2 = await f.req(
      "/",
      jsonInit("POST", { ...validCreate, avatarUrl: "/blob/friends/other.png", status: "pending" }),
    );
    expect(res2.status).toBe(201);
    expect(syncSpy).toHaveBeenCalledTimes(2);
  });

  test("external avatar queries media_assets and syncs only when matched", async () => {
    const syncSpy = trackSpy(
      spyOn(avatarOpsMod, "syncFriendAvatarRef").mockImplementation(() => undefined as never),
    );
    const f = setupFixture();
    const avatarUrl = "https://cdn.example.com/matched.png";
    f.insertMediaAsset(avatarUrl);

    const unmatched = await f.req(
      "/",
      jsonInit("POST", { ...validCreate, avatarUrl: "https://cdn.example.com/unmatched.png" }),
    );
    expect(unmatched.status).toBe(201);
    expect(syncSpy).not.toHaveBeenCalled();

    const matched = await f.req("/", jsonInit("POST", { ...validCreate, avatarUrl }));
    expect(matched.status).toBe(201);
    const body = (await matched.json()) as { friend: { id: number; name: string } };
    expect(syncSpy).toHaveBeenCalledTimes(1);
    expect(syncSpy.mock.calls[0]?.[2]).toBe(body.friend.id);
    expect(f.preparedSqls.some((sql) => sql.includes("FROM media_assets"))).toBe(true);
  });

  test("external avatar tolerates missing media_assets table and rethrows other DB errors as 500", async () => {
    const syncSpy = trackSpy(
      spyOn(avatarOpsMod, "syncFriendAvatarRef").mockImplementation(() => undefined as never),
    );
    const f = setupFixture();
    f.sqlite.exec("DROP TABLE media_assets");
    const okRes = await f.req("/", jsonInit("POST", validCreate));
    expect(okRes.status).toBe(201);
    expect(syncSpy).not.toHaveBeenCalled();

    const f2 = setupFixture();
    const origPrepare = f2.db.prepare;
    f2.db.prepare = ((sql: string) => {
      if (sql.includes("FROM media_assets")) {
        const broken = {
          bind: () => broken,
          first: async () => {
            throw new Error("D1_ERROR: disk I/O failure");
          },
        };
        return broken as unknown as D1PreparedStatement;
      }
      return origPrepare(sql);
    }) as typeof f2.db.prepare;
    const failRes = await f2.req("/", jsonInit("POST", validCreate));
    expect(failRes.status).toBe(500);
    expect(syncSpy).not.toHaveBeenCalled();
  });
});

describe("createAdminFriendsRoutes invariants: delegation routes", () => {
  test("POST /check-health passes selfHost from request URL hostname and returns { checked, results }", async () => {
    const results = [
      { id: 1, healthStatus: "healthy" },
      { id: 2, healthStatus: "unreachable" },
    ];
    const healthSpy = trackSpy(
      spyOn(friendsHealthMod, "checkAllFriendsHealth").mockResolvedValue(results),
    );
    const f = setupFixture();
    const res = await f.req("/check-health", { method: "POST" }, "https://links.rin.test:8443");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ checked: 2, results });
    expect(healthSpy).toHaveBeenCalledTimes(1);
    expect(healthSpy.mock.calls[0]).toEqual([f.db, { selfHost: "links.rin.test", force: true }]);
  });

  test("POST /check-health supports afterId cursor batching and rejects invalid payloads", async () => {
    const batchResult = {
      checked: 1,
      results: [{ id: 3, healthStatus: "healthy" }],
      hasMore: false,
      nextAfterId: null,
      cacheEpoch: 4,
    };
    const batchSpy = trackSpy(
      spyOn(friendsHealthMod, "checkFriendsHealthBatch").mockResolvedValue(batchResult),
    );
    const f = setupFixture();
    const res = await f.req(
      "/check-health",
      jsonInit("POST", { afterId: 2, limit: 20 }),
      "https://links.rin.test",
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(batchResult);
    expect(batchSpy).toHaveBeenCalledTimes(1);
    expect(batchSpy.mock.calls[0]).toEqual([
      f.db,
      { selfHost: "links.rin.test", afterId: 2, limit: 20 },
    ]);

    const bad = await f.req("/check-health", jsonInit("POST", { afterId: -1 }));
    expect(bad.status).toBe(400);
    const badJson = await f.req("/check-health", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{bad",
    });
    expect(badJson.status).toBe(400);
  });

  test("POST /reorder validates ReorderFriendSchema (400) and delegates to reorderFriend", async () => {
    const reorderResult = { ok: true, id: 3, rankKey: "a1", rebalanced: false, cacheEpoch: 9 };
    const reorderSpy = trackSpy(
      spyOn(friendsReorderMod, "reorderFriend").mockResolvedValue(reorderResult),
    );
    const f = setupFixture();

    for (const bad of [
      {},
      { id: 0 },
      { id: -1 },
      { id: "3" },
      { id: 1.5 },
      { id: 3, beforeId: "x" },
    ]) {
      const res = await f.req("/reorder", jsonInit("POST", bad));
      expect(res.status, JSON.stringify(bad)).toBe(400);
    }
    expect(reorderSpy).not.toHaveBeenCalled();

    const valid = await f.req("/reorder", jsonInit("POST", { id: 3, beforeId: 1, afterId: 2 }));
    expect(valid.status).toBe(200);
    expect(await valid.json()).toEqual(reorderResult);
    expect(reorderSpy).toHaveBeenCalledTimes(1);
    expect(reorderSpy.mock.calls[0]).toEqual([f.db, { id: 3, beforeId: 1, afterId: 2 }]);

    const defaults = await f.req("/reorder", jsonInit("POST", { id: 3 }));
    expect(defaults.status).toBe(200);
    expect(reorderSpy.mock.calls[1]?.[1]).toEqual({ id: 3, beforeId: null, afterId: null });
  });
});

describe("createAdminFriendsRoutes invariants: POST /batch", () => {
  test("BatchFriendsSchema rejects empty ids list and invalid actions; nonexistent IDs affect 0 rows", async () => {
    const delSpy = trackSpy(
      spyOn(avatarOpsMod, "deleteFriendMediaRefsBatch").mockResolvedValue(undefined),
    );
    const f = setupFixture();
    expect((await f.req("/batch", jsonInit("POST", { ids: [], action: "approve" }))).status).toBe(
      400,
    );
    expect((await f.req("/batch", jsonInit("POST", { ids: [0], action: "approve" }))).status).toBe(
      400,
    );
    expect((await f.req("/batch", jsonInit("POST", { ids: [1], action: "bogus" }))).status).toBe(
      400,
    );
    expect(
      (
        await f.req(
          "/batch",
          jsonInit("POST", {
            ids: Array.from({ length: 201 }, (_, i) => i + 1),
            action: "approve",
          }),
        )
      ).status,
    ).toBe(400);

    for (const action of ["approve", "reject", "delete"]) {
      const res = await f.req("/batch", jsonInit("POST", { ids: [9001, 9002, 9001], action }));
      expect(res.status).toBe(200);
      const body = (await res.json()) as Record<string, unknown>;
      expect(body).toEqual({
        ok: true,
        action,
        affectedCount: 0,
        affectedIds: [],
        cacheEpoch: 0,
      });
      expect(f.readEpoch()).toBe(1);
    }
    expect(delSpy).not.toHaveBeenCalled();
  });

  test("approve deduplicates ids, skips preApproved SELECTs, updates only status != approved, bumps iff affected", async () => {
    const f = setupFixture();
    f.seedFriend({ id: 1, status: "pending" });
    f.seedFriend({ id: 2, status: "approved" });
    f.seedFriend({ id: 3, status: "rejected" });

    const res = await f.req(
      "/batch",
      jsonInit("POST", { ids: [1, 1, 2, 9999], action: "approve" }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      affectedIds: number[];
      affectedCount: number;
      cacheEpoch: number;
    };
    expect(body.affectedIds).toEqual([1]);
    expect(body.affectedCount).toBe(1);
    expect(body.cacheEpoch).toBeGreaterThan(0);
    expect(f.readEpoch()).toBe(2);
    expect(f.readFriend(1)?.status).toBe("approved");
    expect(f.readFriend(3)?.status).toBe("rejected");

    expect(f.rawBatchSqls).toHaveLength(1);
    const batchSqls = f.rawBatchSqls[0] ?? [];
    expect(batchSqls).toHaveLength(1);
    expect(batchSqls[0]).toContain("UPDATE friends SET status = ?");
    expect(batchSqls[0]).toContain("AND status != ?");
    expect(batchSqls.some((sql) => sql.includes("AND status = 'approved'"))).toBe(false);

    f.rawBatchSqls.length = 0;
    const noop = (await (
      await f.req("/batch", jsonInit("POST", { ids: [2, 2], action: "approve" }))
    ).json()) as {
      ok: boolean;
      action: string;
      affectedIds: number[];
      affectedCount: number;
      cacheEpoch: number;
    };
    expect(noop).toEqual({
      ok: true,
      action: "approve",
      affectedIds: [],
      affectedCount: 0,
      cacheEpoch: 0,
    });
    expect(f.readEpoch()).toBe(2);
    expect(f.rawBatchSqls).toHaveLength(1);
    expect(f.rawBatchSqls[0]).toHaveLength(1);
  });

  test("reject bumps cache.epoch iff at least one affected friend was previously approved", async () => {
    const f = setupFixture();
    f.seedFriend({ id: 1, status: "pending" });
    f.seedFriend({ id: 2, status: "approved" });
    f.seedFriend({ id: 3, status: "rejected" });

    const pendingOnly = (await (
      await f.req("/batch", jsonInit("POST", { ids: [1, 1], action: "reject" }))
    ).json()) as { affectedIds: number[]; cacheEpoch: number };
    expect(pendingOnly.affectedIds).toEqual([1]);
    expect(pendingOnly.cacheEpoch).toBe(0);
    expect(f.readEpoch()).toBe(1);
    expect(f.readFriend(1)?.status).toBe("rejected");

    const alreadyRejected = (await (
      await f.req("/batch", jsonInit("POST", { ids: [3], action: "reject" }))
    ).json()) as { affectedIds: number[]; cacheEpoch: number };
    expect(alreadyRejected.affectedIds).toEqual([]);
    expect(alreadyRejected.cacheEpoch).toBe(0);
    expect(f.readEpoch()).toBe(1);

    const mixed = (await (
      await f.req("/batch", jsonInit("POST", { ids: [2, 3], action: "reject" }))
    ).json()) as { affectedIds: number[]; cacheEpoch: number };
    expect(mixed.affectedIds).toEqual([2]);
    expect(mixed.cacheEpoch).toBeGreaterThan(0);
    expect(f.readEpoch()).toBe(2);
    expect(
      f.rawBatchSqls.some((b) => b.some((sql) => sql.includes("AND status = 'approved'"))),
    ).toBe(true);
  });

  test("delete removes rows, calls deleteFriendMediaRefsBatch iff affectedIds > 0, bumps iff approved deleted", async () => {
    const delSpy = trackSpy(
      spyOn(avatarOpsMod, "deleteFriendMediaRefsBatch").mockResolvedValue(undefined),
    );
    const f = setupFixture();
    f.seedFriend({ id: 1, status: "pending" });
    f.seedFriend({ id: 2, status: "approved" });
    f.seedFriend({ id: 3, status: "rejected" });

    const noop = (await (
      await f.req("/batch", jsonInit("POST", { ids: [9999], action: "delete" }))
    ).json()) as { affectedCount: number; cacheEpoch: number };
    expect(noop.affectedCount).toBe(0);
    expect(noop.cacheEpoch).toBe(0);
    expect(delSpy).not.toHaveBeenCalled();
    expect(f.readEpoch()).toBe(1);

    const nonApproved = (await (
      await f.req("/batch", jsonInit("POST", { ids: [3, 1, 1], action: "delete" }))
    ).json()) as { affectedIds: number[]; affectedCount: number; cacheEpoch: number };
    expect(nonApproved.affectedCount).toBe(2);
    expect(new Set(nonApproved.affectedIds)).toEqual(new Set([1, 3]));
    expect(nonApproved.cacheEpoch).toBe(0);
    expect(f.readEpoch()).toBe(1);
    expect(f.readFriend(1)).toBeNull();
    expect(f.readFriend(3)).toBeNull();
    expect(f.readFriend(2)).not.toBeNull();
    expect(delSpy).toHaveBeenCalledTimes(1);
    expect(delSpy.mock.calls[0]?.[0]).toBe(f.rawDb);
    expect(new Set(delSpy.mock.calls[0]?.[1] as number[])).toEqual(new Set([1, 3]));

    const withApproved = (await (
      await f.req("/batch", jsonInit("POST", { ids: [2], action: "delete" }))
    ).json()) as { affectedIds: number[]; cacheEpoch: number };
    expect(withApproved.affectedIds).toEqual([2]);
    expect(withApproved.cacheEpoch).toBeGreaterThan(0);
    expect(f.readEpoch()).toBe(2);
    expect(f.readFriend(2)).toBeNull();
    expect(delSpy.mock.calls[1]).toEqual([f.rawDb, [2]]);
  });

  test("95 unique IDs chunk into <= 80 batches safely in one rawDb.batch RTT", async () => {
    const delSpy = trackSpy(
      spyOn(avatarOpsMod, "deleteFriendMediaRefsBatch").mockResolvedValue(undefined),
    );
    const ids = Array.from({ length: 95 }, (_, i) => i + 1);

    const approveF = setupFixture();
    for (const id of ids) approveF.seedFriend({ id, status: "pending" });
    const approveRes = await approveF.req(
      "/batch",
      jsonInit("POST", { ids: [...ids, ...ids.slice(0, 5)], action: "approve" }),
    );
    expect(approveRes.status).toBe(200);
    expect(((await approveRes.json()) as { affectedCount: number }).affectedCount).toBe(95);
    expect(approveF.rawBatchSqls).toHaveLength(1);
    const approveBatch = approveF.rawBatchStmts[0] ?? [];
    expect(approveBatch).toHaveLength(2);
    const inSizes = (sqls: string[]) =>
      sqls.map((sql) => sql.match(/IN \(([^)]*)\)/)?.[1]?.split(",").length ?? 0);
    expect(inSizes(approveF.rawBatchSqls[0] ?? [])).toEqual([80, 15]);
    for (const stmt of approveBatch) {
      expect(approveF.paramsByStmt.get(stmt)?.length ?? 999).toBeLessThanOrEqual(100);
    }

    const rejectF = setupFixture();
    for (const id of ids) rejectF.seedFriend({ id, status: id % 2 === 0 ? "approved" : "pending" });
    const rejectRes = await rejectF.req("/batch", jsonInit("POST", { ids, action: "reject" }));
    expect(rejectRes.status).toBe(200);
    expect(((await rejectRes.json()) as { affectedCount: number }).affectedCount).toBe(95);
    expect(rejectF.rawBatchSqls).toHaveLength(1);
    expect(inSizes(rejectF.rawBatchSqls[0] ?? [])).toEqual([80, 15, 80, 15]);
    for (const stmt of rejectF.rawBatchStmts[0] ?? []) {
      expect(rejectF.paramsByStmt.get(stmt)?.length ?? 999).toBeLessThanOrEqual(100);
    }

    const deleteF = setupFixture();
    for (const id of ids) deleteF.seedFriend({ id, status: "approved" });
    const deleteRes = await deleteF.req("/batch", jsonInit("POST", { ids, action: "delete" }));
    expect(deleteRes.status).toBe(200);
    expect(((await deleteRes.json()) as { affectedCount: number }).affectedCount).toBe(95);
    expect(deleteF.rawBatchSqls).toHaveLength(1);
    expect(inSizes(deleteF.rawBatchSqls[0] ?? [])).toEqual([80, 15, 80, 15]);
    expect(
      (deleteF.sqlite.prepare("SELECT COUNT(*) AS c FROM friends").get() as { c: number }).c,
    ).toBe(0);
    expect(delSpy).toHaveBeenCalledTimes(1);
  });
});

describe("createAdminFriendsRoutes invariants: POST /localize-avatars", () => {
  const inlineResponse = {
    ok: true,
    localizedCount: 0,
    skippedCount: 1,
    failedCount: 0,
    results: [{ id: 1, status: "skipped" as const }],
    cacheEpoch: 0,
  };

  test("deduplicates ids and runs inline at exact threshold boundary or below when queue present/absent", async () => {
    const threshold = friendsAvatarsMod.LOCALIZE_AVATARS_QUEUE_THRESHOLD;
    const localizeSpy = trackSpy(
      spyOn(friendsAvatarsMod, "localizeFriendAvatars").mockResolvedValue(inlineResponse),
    );
    const enqueueSpy = trackSpy(
      spyOn(taskQueueMod, "enqueueTaskBatch").mockResolvedValue(undefined),
    );

    const f = setupFixture({ withQueue: true });
    const boundaryUnique = Array.from({ length: threshold }, (_, i) => i + 1);
    const withDupes = [...boundaryUnique, boundaryUnique[0]!, boundaryUnique[1]!];
    const res = await f.req(
      "/localize-avatars",
      jsonInit("POST", { ids: withDupes }),
      "https://links.rin.test:8443",
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(inlineResponse);
    expect(localizeSpy).toHaveBeenCalledTimes(1);
    expect(localizeSpy.mock.calls[0]?.[1]).toEqual(boundaryUnique);
    expect(localizeSpy.mock.calls[0]?.[2]).toEqual({ emit: emitStub });
    expect(enqueueSpy).not.toHaveBeenCalled();

    const smallIds = [3, 3, 4];
    await f.req("/localize-avatars", jsonInit("POST", { ids: smallIds }));
    expect(localizeSpy.mock.calls[1]?.[1]).toEqual([3, 4]);

    const fNoQueue = setupFixture({ withQueue: false });
    const aboveBoundary = Array.from({ length: threshold + 1 }, (_, i) => i + 1);
    const noQueueRes = await fNoQueue.req(
      "/localize-avatars",
      jsonInit("POST", { ids: aboveBoundary }),
    );
    expect(noQueueRes.status).toBe(200);
    expect(localizeSpy.mock.calls[2]?.[1]).toEqual(aboveBoundary);
    expect(enqueueSpy).not.toHaveBeenCalled();
  });

  test("above exact threshold + 1 with TASK_QUEUE enqueues LOCALIZE_AVATARS_QUEUE_CHUNK tasks and returns 202 payload", async () => {
    const threshold = friendsAvatarsMod.LOCALIZE_AVATARS_QUEUE_THRESHOLD;
    const chunkSize = friendsAvatarsMod.LOCALIZE_AVATARS_QUEUE_CHUNK;
    const taskType = friendsAvatarsMod.LOCALIZE_AVATARS_QUEUE_TASK;
    const localizeSpy = trackSpy(
      spyOn(friendsAvatarsMod, "localizeFriendAvatars").mockResolvedValue(inlineResponse),
    );
    const enqueueSpy = trackSpy(
      spyOn(taskQueueMod, "enqueueTaskBatch").mockResolvedValue(undefined),
    );

    const f = setupFixture({ withQueue: true });
    const total = Math.max(threshold + 1, chunkSize * 2 + 1);
    const uniqueIds = Array.from({ length: total }, (_, i) => i + 100);
    const res = await f.req(
      "/localize-avatars",
      jsonInit("POST", { ids: [...uniqueIds, uniqueIds[0]!] }),
      "https://links.rin.test:8443",
    );
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({
      ok: true,
      mode: "queue",
      queuedCount: total,
      localizedCount: 0,
      skippedCount: 0,
      failedCount: 0,
      results: [],
      cacheEpoch: 0,
    });
    expect(localizeSpy).not.toHaveBeenCalled();
    expect(enqueueSpy).toHaveBeenCalledTimes(1);
    expect(enqueueSpy.mock.calls[0]?.[0]).toBe(f.env as never);

    const expectedTasks: Array<{
      type: string;
      data: { ids: number[]; selfOrigin: string; uploaderId: number };
    }> = [];
    for (let i = 0; i < uniqueIds.length; i += chunkSize) {
      expectedTasks.push({
        type: taskType,
        data: {
          ids: uniqueIds.slice(i, i + chunkSize),
          selfOrigin: "https://links.rin.test:8443",
          uploaderId: 42,
        },
      });
    }
    expect(expectedTasks.length).toBeGreaterThan(1);
    for (const t of expectedTasks) expect(t.data.ids.length).toBeLessThanOrEqual(chunkSize);
    expect(enqueueSpy.mock.calls[0]?.[1]).toEqual(expectedTasks);
    expect(f.queueSent).toHaveLength(0);
  });
});

describe("createAdminFriendsRoutes invariants: POST /recompress-avatars", () => {
  test("forwards runtime and options verbatim; returns 202 for queue, 200 for sync/browser", async () => {
    const recompressSpy = trackSpy(spyOn(friendsRecompressMod, "recompressFriendAvatarsByIds"));
    const customEmit = {
      parallel: async () => {},
      serial: async () => {},
      bail: async () => undefined,
    } as unknown as PluginRuntimeContext["emit"];
    const f = setupFixture({ emit: customEmit, withQueue: true });

    const queueResult = {
      ok: true,
      mode: "queue" as const,
      queuedCount: 4,
      compressedCount: 0,
      cacheEpoch: 0,
    };
    recompressSpy.mockResolvedValueOnce(queueResult);
    const queueRes = await f.req(
      "/recompress-avatars",
      jsonInit("POST", { ids: [5, 6], force: true }),
      "https://links.rin.test:8443",
    );
    expect(queueRes.status).toBe(202);
    expect(await queueRes.json()).toEqual(queueResult);
    const firstCall = recompressSpy.mock.calls[0]!;
    const runtime = firstCall[0] as unknown as Record<string, unknown>;
    expect(runtime.db).toBe(f.db);
    expect(runtime.rawDb).toBe(f.rawDb);
    expect(runtime.env).toBe(f.env);
    expect(runtime.selfOrigin).toBe("https://links.rin.test:8443");
    expect(runtime.uploaderId).toBe(42);
    expect(runtime.context).toBeDefined();
    expect((runtime.context as { get: (k: string) => unknown }).get("db")).toBe(f.db);
    expect(firstCall[1]).toEqual({ ids: [5, 6], force: true, allowQueue: true, emit: customEmit });
    expect((firstCall[1] as { emit: unknown }).emit).toBe(customEmit);

    const syncResult = { ok: true, mode: "sync" as const, compressedCount: 2, cacheEpoch: 5 };
    recompressSpy.mockResolvedValueOnce(syncResult);
    const syncRes = await f.req("/recompress-avatars", jsonInit("POST", {}));
    expect(syncRes.status).toBe(200);
    expect(await syncRes.json()).toEqual(syncResult);
    expect(recompressSpy.mock.calls[1]?.[1]).toEqual({
      ids: undefined,
      force: false,
      allowQueue: true,
      emit: customEmit,
    });

    const browserResult = { ok: true, mode: "browser" as const, targets: [], compressedCount: 0 };
    recompressSpy.mockResolvedValueOnce(browserResult);
    const browserRes = await f.req(
      "/recompress-avatars",
      jsonInit("POST", { ids: [9], force: false }),
    );
    expect(browserRes.status).toBe(200);
    expect(await browserRes.json()).toEqual(browserResult);
  });

  test("rejects invalid recompress payloads with 400 before delegation", async () => {
    const recompressSpy = trackSpy(
      spyOn(friendsRecompressMod, "recompressFriendAvatarsByIds").mockResolvedValue({
        ok: true,
        mode: "sync",
      }),
    );
    const f = setupFixture();
    for (const bad of [
      { ids: [0] },
      { ids: [-1] },
      { ids: "abc" },
      { ids: Array.from({ length: 201 }, (_, i) => i + 1) },
    ]) {
      expect((await f.req("/recompress-avatars", jsonInit("POST", bad))).status).toBe(400);
    }
    expect(recompressSpy).not.toHaveBeenCalled();
  });
});

describe("createAdminFriendsRoutes invariants: PATCH /:id", () => {
  test("invalid id returns 400, missing id returns 404 without sync", async () => {
    const syncSpy = trackSpy(
      spyOn(avatarOpsMod, "syncFriendAvatarRef").mockImplementation(() => undefined as never),
    );
    const f = setupFixture();
    for (const badId of ["abc", "1.5", "12abc"]) {
      const res = await f.req(`/${badId}`, jsonInit("PATCH", { description: "ok" }));
      expect(res.status).toBe(400);
    }
    const missing = await f.req("/99999", jsonInit("PATCH", { description: "ok" }));
    expect(missing.status).toBe(404);
    expect(syncSpy).not.toHaveBeenCalled();
    expect(f.readEpoch()).toBe(1);
  });

  test("affectsPublic bumps epoch iff existing approved OR resulting status approved", async () => {
    const syncSpy = trackSpy(
      spyOn(avatarOpsMod, "syncFriendAvatarRef").mockImplementation(() => undefined as never),
    );
    const f = setupFixture();
    const transitions: Array<{
      from: FriendStatusKind;
      body: Record<string, unknown>;
      bump: boolean;
    }> = [
      { from: "approved", body: { description: "approved stays approved" }, bump: true },
      { from: "approved", body: { status: "rejected" }, bump: true },
      { from: "pending", body: { status: "approved" }, bump: true },
      { from: "pending", body: { status: "pending", description: "same" }, bump: false },
      { from: "pending", body: { description: "pending desc" }, bump: false },
      { from: "pending", body: { status: "rejected" }, bump: false },
      { from: "rejected", body: { status: "pending" }, bump: false },
      { from: "rejected", body: { status: "rejected" }, bump: false },
    ];
    let expectedEpoch = 1;
    for (const [i, tc] of transitions.entries()) {
      const id = 100 + i;
      f.seedFriend({ id, status: tc.from });
      const res = await f.req(`/${id}`, jsonInit("PATCH", tc.body));
      expect(res.status).toBe(200);
      const body = (await res.json()) as { cacheEpoch: number };
      if (tc.bump) expectedEpoch += 1;
      expect(body.cacheEpoch > 0, JSON.stringify(tc)).toBe(tc.bump);
      expect(f.readEpoch(), JSON.stringify(tc)).toBe(expectedEpoch);
    }
    expect(syncSpy).not.toHaveBeenCalled();
  });

  test("rssUrl omitted leaves intact; '' or null or whitespace clears; valid URL updates; bad URL 400", async () => {
    trackSpy(
      spyOn(avatarOpsMod, "syncFriendAvatarRef").mockImplementation(() => undefined as never),
    );
    const f = setupFixture();
    f.seedFriend({ id: 1, status: "pending", rssUrl: "https://old.example/feed.xml" });

    const patchRss = async (body: Record<string, unknown>) => {
      const res = await f.req("/1", jsonInit("PATCH", body));
      expect(res.status).toBe(200);
      return ((await res.json()) as { friend: { rssUrl: string | null } }).friend.rssUrl;
    };

    expect(await patchRss({ description: "no rss" })).toBe("https://old.example/feed.xml");
    expect(f.readFriend(1)?.rss_url).toBe("https://old.example/feed.xml");
    expect(await patchRss({ rssUrl: "" })).toBeNull();
    expect(f.readFriend(1)?.rss_url).toBeNull();

    f.sqlite
      .prepare("UPDATE friends SET rss_url = ? WHERE id = 1")
      .run("https://old.example/feed.xml");
    expect(await patchRss({ rssUrl: null })).toBeNull();

    f.sqlite
      .prepare("UPDATE friends SET rss_url = ? WHERE id = 1")
      .run("https://old.example/feed.xml");
    expect(await patchRss({ rssUrl: "   " })).toBeNull();

    expect(await patchRss({ rssUrl: "  https://new.example/feed.xml  " })).toBe(
      "https://new.example/feed.xml",
    );
    for (const bad of ["javascript:alert(1)", "ftp://example.com/feed"]) {
      expect((await f.req("/1", jsonInit("PATCH", { rssUrl: bad }))).status).toBe(400);
    }
    expect(f.readFriend(1)?.rss_url).toBe("https://new.example/feed.xml");
  });

  test("calls syncFriendAvatarRef iff avatarUrl !== undefined or name !== undefined", async () => {
    const syncSpy = trackSpy(
      spyOn(avatarOpsMod, "syncFriendAvatarRef").mockImplementation(() => undefined as never),
    );
    const f = setupFixture({ emit: emitStub });
    f.seedFriend({
      id: 1,
      status: "pending",
      name: "Orig",
      avatarUrl: "https://cdn.example.com/a.png",
    });

    for (const body of [
      { description: "desc only" },
      { sortOrder: 7 },
      { siteUrl: "https://other.example/" },
      { status: "rejected" },
      { description: "d", sortOrder: 3 },
    ]) {
      const res = await f.req("/1", jsonInit("PATCH", body));
      expect(res.status).toBe(200);
    }
    expect(syncSpy).not.toHaveBeenCalled();

    const nameRes = await f.req("/1", jsonInit("PATCH", { name: "Renamed" }));
    expect(nameRes.status).toBe(200);
    expect(syncSpy).toHaveBeenCalledTimes(1);
    expect(syncSpy.mock.calls[0]).toEqual([
      f.rawDb,
      emitStub,
      1,
      "Renamed",
      "https://cdn.example.com/a.png",
    ]);

    const avatarRes = await f.req("/1", jsonInit("PATCH", { avatarUrl: "/blob/new.png" }));
    expect(avatarRes.status).toBe(200);
    expect(syncSpy).toHaveBeenCalledTimes(2);
    expect(syncSpy.mock.calls[1]).toEqual([f.rawDb, emitStub, 1, "Renamed", "/blob/new.png"]);

    const relRes = await f.req("/1", jsonInit("PATCH", { avatarUrl: "/avatar.png" }));
    expect(relRes.status).toBe(200);
    expect(syncSpy).toHaveBeenCalledTimes(3);
    expect(syncSpy.mock.calls[2]).toEqual([f.rawDb, emitStub, 1, "Renamed", "/avatar.png"]);

    const createRelRes = await f.req(
      "/",
      jsonInit("POST", { ...validCreate, avatarUrl: "/avatar.png", status: "pending" }),
    );
    expect(createRelRes.status).toBe(201);
    // Static root-relative path is not in media_assets and not a /blob/ candidate, so no media sync call on create
    expect(syncSpy).toHaveBeenCalledTimes(3);

    for (const badAvatar of [
      "bad://x",
      "//evil.com/a.png",
      "/bad\\a.png",
      "not-a-url",
      "javascript:alert(1)",
    ]) {
      expect((await f.req("/1", jsonInit("PATCH", { avatarUrl: badAvatar }))).status).toBe(400);
    }
    expect(syncSpy).toHaveBeenCalledTimes(3);
  });
});

describe("createAdminFriendsRoutes invariants: DELETE /:id", () => {
  test("invalid id -> 400, missing id -> 404; deleteFriendMediaRefsBatch and cache bump match deleted status", async () => {
    const delSpy = trackSpy(
      spyOn(avatarOpsMod, "deleteFriendMediaRefsBatch").mockResolvedValue(undefined),
    );
    const f = setupFixture();
    f.seedFriend({ id: 11, status: "approved" });
    f.seedFriend({ id: 12, status: "pending" });
    f.seedFriend({ id: 13, status: "rejected" });

    expect((await f.req("/abc", { method: "DELETE" })).status).toBe(400);
    expect((await f.req("/99999", { method: "DELETE" })).status).toBe(404);
    expect(delSpy).not.toHaveBeenCalled();
    expect(f.readEpoch()).toBe(1);

    const approvedRes = await f.req("/11", { method: "DELETE" });
    expect(approvedRes.status).toBe(200);
    const approvedBody = (await approvedRes.json()) as { ok: boolean; cacheEpoch: number };
    expect(approvedBody.ok).toBe(true);
    expect(approvedBody.cacheEpoch).toBeGreaterThan(0);
    expect(f.readEpoch()).toBe(2);
    expect(f.readFriend(11)).toBeNull();
    expect(delSpy.mock.calls[0]).toEqual([f.rawDb, [11]]);

    for (const id of [12, 13]) {
      const res = await f.req(`/${id}`, { method: "DELETE" });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true, cacheEpoch: 0 });
      expect(delSpy.mock.lastCall).toEqual([f.rawDb, [id]]);
    }
    expect(f.readEpoch()).toBe(2);
  });

  test("real media_references cleanup removes friend refs and tolerates missing media_references table", async () => {
    const f = setupFixture();
    f.seedFriend({ id: 21, status: "approved" });
    f.seedFriend({ id: 22, status: "approved" });
    f.sqlite
      .prepare(
        "INSERT INTO media_references (media_key, ref_kind, ref_id, ref_label) VALUES ('k21', 'friend', 21, 'A'), ('k22', 'friend', 22, 'B'), ('p1', 'post', 21, 'Post')",
      )
      .run();
    const res = await f.req("/21", { method: "DELETE" });
    expect(res.status).toBe(200);
    const remaining = f.sqlite
      .prepare("SELECT media_key, ref_kind, ref_id FROM media_references ORDER BY media_key")
      .all();
    expect(remaining).toEqual([
      { media_key: "k22", ref_kind: "friend", ref_id: 22 },
      { media_key: "p1", ref_kind: "post", ref_id: 21 },
    ]);

    const noTableF = setupFixture({ withMediaRefsTable: false });
    noTableF.seedFriend({ id: 5, status: "pending" });
    const res2 = await noTableF.req("/5", { method: "DELETE" });
    expect(res2.status).toBe(200);
    expect(noTableF.readFriend(5)).toBeNull();
  });
});
