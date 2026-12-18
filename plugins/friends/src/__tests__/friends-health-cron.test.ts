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
});
