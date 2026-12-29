import { Database } from "bun:sqlite";
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { CronContext, CronService } from "@openrin/plugin-kernel/server";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import * as healthMod from "../server/friends-health.ts";
import { friendsServerPlugin } from "../server.ts";

const spies: Array<{ mockRestore: () => void }> = [];

afterEach(() => {
  for (const spy of spies.splice(0)) {
    spy.mockRestore();
  }
});

describe("friends:health cron handler (#536)", () => {
  test("passes selfHost derived from env.SITE_ORIGIN to checkAllFriendsHealth", async () => {
    const sqlite = new Database(":memory:");
    sqlite.exec(
      readFileSync(resolve(import.meta.dir, "../../../../migrations/0000_init.sql"), "utf8"),
    );
    const now = new Date().toISOString();
    sqlite
      .prepare(
        "INSERT INTO friends (id, name, description, avatar_url, site_url, status, sort_order, health_status, created_at, updated_at) VALUES (1, 'Self', '', '', 'https://blog.example.com/', 'approved', 0, 'unknown', ?, ?)",
      )
      .run(now, now);
    const d1 = createSqliteD1Mock(sqlite);

    const registered = new Map<string, (ctx: CronContext) => Promise<void>>();
    const mockCron: CronService = {
      register(id, handler) {
        registered.set(id, handler);
        return () => {
          registered.delete(id);
        };
      },
    };
    const noopRouter = {
      route: () => () => {},
      lazy: () => () => {},
      use: () => () => {},
    };

    const healthSpy = spyOn(healthMod, "checkAllFriendsHealth");
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async () => {
      throw new Error("should not fetch own domain");
    }) as unknown as typeof fetch);
    spies.push(healthSpy, fetchSpy);

    friendsServerPlugin.apply(
      {
        require: (name: string) => {
          if (name === "cron") return mockCron;
          if (name === "router") return noopRouter;
          throw new Error(`unexpected require: ${name}`);
        },
        service: () => undefined,
        inject: () => {},
        on: () => () => {},
        emit: { parallel: async () => {}, serial: async () => {}, bail: async () => undefined },
        onDispose: () => {},
      } as never,
      {} as never,
    );

    const handler = registered.get("friends:health");
    expect(handler).toBeDefined();

    await handler!({
      db: d1 as never,
      env: { SITE_ORIGIN: "https://blog.example.com" },
      controller: {},
      execCtx: {},
    });

    expect(healthSpy).toHaveBeenCalledTimes(1);
    expect(healthSpy.mock.calls[0]?.[1]).toEqual({ selfHost: "blog.example.com" });
    expect(fetchSpy).toHaveBeenCalledTimes(0);

    const row = sqlite.prepare("SELECT health_status FROM friends WHERE id = 1").get() as {
      health_status: string;
    };
    expect(row.health_status).toBe("healthy");
  });

  test("blocks private/metadata hosts on initial URL and redirect hops, and skips epoch bump when unchanged", async () => {
    const sqlite = new Database(":memory:");
    sqlite.exec(
      readFileSync(resolve(import.meta.dir, "../../../../migrations/0000_init.sql"), "utf8"),
    );
    const now = new Date().toISOString();
    sqlite
      .prepare(
        "INSERT INTO friends (id, name, description, avatar_url, site_url, status, sort_order, health_status, last_checked_at, created_at, updated_at) VALUES (1, 'Loop', '', '', 'http://127.0.0.1/admin', 'approved', 0, 'unreachable', '2020-01-01T00:00:00Z', ?, ?)",
      )
      .run(now, now);
    sqlite
      .prepare(
        "INSERT INTO friends (id, name, description, avatar_url, site_url, status, sort_order, health_status, last_checked_at, created_at, updated_at) VALUES (2, 'Redir', '', '', 'https://public.example.com/', 'approved', 1, 'unreachable', '2020-01-01T00:00:00Z', ?, ?)",
      )
      .run(now, now);
    sqlite
      .prepare(
        "INSERT INTO site_settings (key, value_json, is_public) VALUES ('cache.epoch', '7', 1)",
      )
      .run();
    const d1 = createSqliteD1Mock(sqlite);

    const requestedUrls: string[] = [];
    const results = await healthMod.checkAllFriendsHealth(d1 as never, {
      fetchImpl: (async (input, init) => {
        requestedUrls.push(String(input));
        expect(init?.redirect).toBe("manual");
        return new Response(null, {
          status: 302,
          headers: { Location: "http://169.254.169.254/latest/meta-data/" },
        });
      }) as typeof fetch,
    });

    expect(requestedUrls).toEqual(["https://public.example.com/"]);
    expect(results).toEqual([
      { id: 1, healthStatus: "unreachable" },
      { id: 2, healthStatus: "unreachable" },
    ]);
    const epochRow = sqlite
      .prepare("SELECT value_json FROM site_settings WHERE key = 'cache.epoch'")
      .get() as { value_json: string };
    expect(epochRow.value_json).toBe("7");
  });

  test("skips rows checked <6h ago and skips updating last_checked_at when unchanged between 6h and 24h", async () => {
    const sqlite = new Database(":memory:");
    sqlite.exec(
      readFileSync(resolve(import.meta.dir, "../../../../migrations/0000_init.sql"), "utf8"),
    );
    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();
    const recentChecked = new Date(nowMs - 2 * 60 * 60 * 1000).toISOString();
    const midChecked = new Date(nowMs - 8 * 60 * 60 * 1000).toISOString();
    const staleChecked = new Date(nowMs - 30 * 60 * 60 * 1000).toISOString();

    sqlite
      .prepare(
        "INSERT INTO friends (id, name, description, avatar_url, site_url, status, sort_order, health_status, last_checked_at, created_at, updated_at) VALUES " +
          "(1, 'Recent', '', '', 'https://recent.example.com/', 'approved', 0, 'healthy', ?, ?, ?), " +
          "(2, 'Mid', '', '', 'https://mid.example.com/', 'approved', 1, 'healthy', ?, ?, ?), " +
          "(3, 'Stale', '', '', 'https://stale.example.com/', 'approved', 2, 'healthy', ?, ?, ?)",
      )
      .run(recentChecked, now, now, midChecked, now, now, staleChecked, now, now);
    const d1 = createSqliteD1Mock(sqlite);

    const probedHosts: string[] = [];
    const results = await healthMod.checkAllFriendsHealth(d1 as never, {
      fetchImpl: (async (input) => {
        probedHosts.push(new URL(String(input)).hostname);
        return new Response(null, { status: 200 });
      }) as typeof fetch,
    });

    expect(probedHosts.sort()).toEqual(["mid.example.com", "stale.example.com"]);
    expect(results.map((r) => r.id).sort()).toEqual([2, 3]);

    const rows = sqlite
      .prepare("SELECT id, last_checked_at FROM friends ORDER BY id ASC")
      .all() as Array<{ id: number; last_checked_at: string }>;
    expect(rows[0]?.last_checked_at).toBe(recentChecked);
    expect(rows[1]?.last_checked_at).toBe(midChecked);
    expect(rows[2]?.last_checked_at).not.toBe(staleChecked);
  });

  test("force mode probes recently checked rows and refreshes last_checked_at without bumping epoch when unchanged", async () => {
    const sqlite = new Database(":memory:");
    sqlite.exec(
      readFileSync(resolve(import.meta.dir, "../../../../migrations/0000_init.sql"), "utf8"),
    );
    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();
    const recentChecked = new Date(nowMs - 5 * 60 * 1000).toISOString();

    sqlite
      .prepare(
        "INSERT INTO friends (id, name, description, avatar_url, site_url, status, sort_order, health_status, last_checked_at, created_at, updated_at) VALUES " +
          "(1, 'Recent', '', '', 'https://recent.example.com/', 'approved', 0, 'healthy', ?, ?, ?)",
      )
      .run(recentChecked, now, now);
    sqlite
      .prepare(
        "INSERT INTO site_settings (key, value_json, is_public) VALUES ('cache.epoch', '7', 1)",
      )
      .run();
    const d1 = createSqliteD1Mock(sqlite);

    const probedHosts: string[] = [];
    const results = await healthMod.checkAllFriendsHealth(d1 as never, {
      force: true,
      fetchImpl: (async (input) => {
        probedHosts.push(new URL(String(input)).hostname);
        return new Response(null, { status: 200 });
      }) as typeof fetch,
    });

    expect(probedHosts).toEqual(["recent.example.com"]);
    expect(results).toEqual([{ id: 1, healthStatus: "healthy" }]);

    const row = sqlite.prepare("SELECT last_checked_at FROM friends WHERE id = 1").get() as {
      last_checked_at: string;
    };
    expect(row.last_checked_at).not.toBe(recentChecked);

    const epochRow = sqlite
      .prepare("SELECT value_json FROM site_settings WHERE key = 'cache.epoch'")
      .get() as { value_json: string };
    expect(epochRow.value_json).toBe("7");
  });

  test("force mode prioritizes unreachable/unknown links ahead of healthy links and recovers unreachable -> healthy", async () => {
    const sqlite = new Database(":memory:");
    sqlite.exec(
      readFileSync(resolve(import.meta.dir, "../../../../migrations/0000_init.sql"), "utf8"),
    );
    const now = new Date().toISOString();
    const older = "2026-12-01T00:00:00.000Z";
    const newer = "2026-12-27T00:00:00.000Z";
    sqlite
      .prepare(
        "INSERT INTO friends (id, name, description, avatar_url, site_url, status, sort_order, health_status, last_checked_at, created_at, updated_at) VALUES " +
          "(1, 'HealthyOld', '', '', 'https://h1.example.com/', 'approved', 0, 'healthy', ?, ?, ?), " +
          "(2, 'HealthyOld2', '', '', 'https://h2.example.com/', 'approved', 1, 'healthy', ?, ?, ?), " +
          "(3, 'UnreachableNew', '', '', 'https://u1.example.com/', 'approved', 2, 'unreachable', ?, ?, ?)",
      )
      .run(older, now, now, older, now, now, newer, now, now);
    sqlite
      .prepare(
        "INSERT INTO site_settings (key, value_json, is_public) VALUES ('cache.epoch', '7', 1)",
      )
      .run();
    const d1 = createSqliteD1Mock(sqlite);

    const results = await healthMod.checkAllFriendsHealth(d1 as never, {
      force: true,
      limit: 1,
      fetchImpl: (async () => new Response(null, { status: 200 })) as unknown as typeof fetch,
    });
    expect(results).toEqual([{ id: 3, healthStatus: "healthy" }]);

    const row = sqlite.prepare("SELECT health_status FROM friends WHERE id = 3").get() as {
      health_status: string;
    };
    expect(row.health_status).toBe("healthy");

    const epochRow = sqlite
      .prepare("SELECT value_json FROM site_settings WHERE key = 'cache.epoch'")
      .get() as { value_json: string };
    expect(epochRow.value_json).toBe("8");
  });

  test("checkFriendsHealthBatch paginates across all approved links and bumps cache.epoch only when status flips", async () => {
    const sqlite = new Database(":memory:");
    sqlite.exec(
      readFileSync(resolve(import.meta.dir, "../../../../migrations/0000_init.sql"), "utf8"),
    );
    const now = new Date().toISOString();
    sqlite
      .prepare(
        "INSERT INTO friends (id, name, description, avatar_url, site_url, status, sort_order, health_status, last_checked_at, created_at, updated_at) VALUES " +
          "(1, 'F1', '', '', 'https://f1.example.com/', 'approved', 0, 'healthy', ?, ?, ?), " +
          "(2, 'F2', '', '', 'https://f2.example.com/', 'approved', 1, 'healthy', ?, ?, ?), " +
          "(3, 'F3', '', '', 'https://f3.example.com/', 'approved', 2, 'unreachable', ?, ?, ?)",
      )
      .run(now, now, now, now, now, now, now, now, now);
    sqlite
      .prepare(
        "INSERT INTO site_settings (key, value_json, is_public) VALUES ('cache.epoch', '7', 1)",
      )
      .run();
    const d1 = createSqliteD1Mock(sqlite);

    const fetchOk = (async () => new Response(null, { status: 200 })) as unknown as typeof fetch;
    const batch1 = await healthMod.checkFriendsHealthBatch(d1 as never, {
      afterId: 0,
      limit: 2,
      fetchImpl: fetchOk,
    });
    expect(batch1).toEqual({
      checked: 2,
      results: [
        { id: 1, healthStatus: "healthy" },
        { id: 2, healthStatus: "healthy" },
      ],
      hasMore: true,
      nextAfterId: 2,
      cacheEpoch: 0,
    });

    const batch2 = await healthMod.checkFriendsHealthBatch(d1 as never, {
      afterId: batch1.nextAfterId!,
      limit: 2,
      fetchImpl: fetchOk,
    });
    expect(batch2).toEqual({
      checked: 1,
      results: [{ id: 3, healthStatus: "healthy" }],
      hasMore: false,
      nextAfterId: null,
      cacheEpoch: 8,
    });

    const row3 = sqlite.prepare("SELECT health_status FROM friends WHERE id = 3").get() as {
      health_status: string;
    };
    expect(row3.health_status).toBe("healthy");
  });

  test("marks friend unreachable when MAX_HEALTH_REDIRECTS is exceeded and guards non-finite afterId", async () => {
    const sqlite = new Database(":memory:");
    sqlite.exec(
      readFileSync(resolve(import.meta.dir, "../../../../migrations/0000_init.sql"), "utf8"),
    );
    const now = new Date().toISOString();
    sqlite
      .prepare(
        "INSERT INTO friends (id, name, description, avatar_url, site_url, status, sort_order, health_status, last_checked_at, created_at, updated_at) VALUES " +
          "(1, 'LoopRedir', '', '', 'https://loop.example.com/0', 'approved', 0, 'healthy', '2020-01-01T00:00:00Z', ?, ?)",
      )
      .run(now, now);
    const d1 = createSqliteD1Mock(sqlite);

    let hop = 0;
    const redirectLoopFetch = (async () => {
      hop += 1;
      return new Response(null, {
        status: 302,
        headers: { Location: `https://loop.example.com/${hop}` },
      });
    }) as unknown as typeof fetch;

    const results = await healthMod.checkAllFriendsHealth(d1 as never, {
      fetchImpl: redirectLoopFetch,
    });
    expect(results).toEqual([{ id: 1, healthStatus: "unreachable" }]);
    const row1 = sqlite.prepare("SELECT health_status FROM friends WHERE id = 1").get() as {
      health_status: string;
    };
    expect(row1.health_status).toBe("unreachable");

    const okFetch = (async () => new Response(null, { status: 200 })) as unknown as typeof fetch;
    for (const badAfterId of [Number.NaN, Number.POSITIVE_INFINITY, -5]) {
      const batch = await healthMod.checkFriendsHealthBatch(d1 as never, {
        afterId: badAfterId,
        limit: 10,
        fetchImpl: okFetch,
      });
      expect(batch.checked).toBe(1);
      expect(batch.results).toEqual([{ id: 1, healthStatus: "healthy" }]);
    }
  });
});
