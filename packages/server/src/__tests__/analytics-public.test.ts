import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createPublicAnalyticsApp } from "../../../../plugins/analytics/src/routes-public.ts";
import type { RinEnv } from "../env.ts";
import { createSqliteD1Mock } from "./d1-mock.ts";

function setupTestDb() {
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
  sqlite.exec(
    readFileSync(
      resolve(
        import.meta.dir,
        "../../../../node_modules/@openrin/db/migrations/0003_analytics_timeseries.sql",
      ),
      "utf8",
    ),
  );
  const now = new Date().toISOString();
  sqlite
    .prepare(
      "INSERT INTO users (id, username, display_name, password_hash, role, created_at, updated_at) VALUES (1, 'admin', 'Admin', 'hash', 'admin', ?, ?)",
    )
    .run(now, now);
  sqlite
    .prepare(
      "INSERT INTO entries (id, slug, type, status, author_id, created_at, updated_at, published_at) VALUES (1, 'hello', 'post', 'published', 1, ?, ?, ?)",
    )
    .run(now, now, now);
  sqlite
    .prepare(
      "INSERT INTO entries (id, slug, type, status, author_id, created_at, updated_at) VALUES (2, 'draft', 'post', 'draft', 1, ?, ?)",
    )
    .run(now, now);
  sqlite
    .prepare(
      "INSERT INTO site_settings (key, value_json, updated_at) VALUES ('modules.states', ?, ?)",
    )
    .run(JSON.stringify({ analytics: true, "analytics-insights": false }), now);

  const d1 = createSqliteD1Mock(sqlite);
  let batchCount = 0;
  const origBatch = d1.batch.bind(d1);
  d1.batch = async (stmts) => {
    batchCount += 1;
    return origBatch(stmts);
  };
  return { sqlite, env: { DB: d1 } as unknown as RinEnv, getBatchCount: () => batchCount };
}

describe("@openrin/server/analytics lightweight Hono sub-app", () => {
  test("POST /visit validates input and records PV + UV in 1 D1 batch RTT without waitUntil", async () => {
    const app = createPublicAnalyticsApp();
    const { env, getBatchCount } = setupTestDb();
    const pending: Promise<unknown>[] = [];
    const ctx = {
      waitUntil: (p: Promise<unknown>) => pending.push(p),
      passThroughOnException: () => {},
    } as unknown as ExecutionContext;

    const badRes = await app.fetch(
      new Request("https://rin.example/api/v1/analytics/visit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entryId: -5 }),
      }),
      env,
      ctx,
    );
    expect(badRes.status).toBe(400);

    const draftRes = await app.fetch(
      new Request("https://rin.example/api/v1/analytics/visit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entryId: 2 }),
      }),
      env,
      ctx,
    );
    expect(draftRes.status).toBe(404);

    const okRes = await app.fetch(
      new Request("https://rin.example/api/v1/analytics/visit", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "cf-connecting-ip": "203.0.113.10",
          "user-agent": "RinAgent/1.0",
        },
        body: JSON.stringify({ entryId: 1 }),
      }),
      env,
      ctx,
    );
    expect(okRes.status).toBe(200);
    expect(getBatchCount()).toBe(2);
    expect(pending).toHaveLength(0);

    const body = (await okRes.json()) as { entryId: number; pv: number; uv: number };
    expect(body).toEqual({ entryId: 1, pv: 1, uv: 1 });

    const statsRes = await app.fetch(
      new Request("https://rin.example/api/v1/analytics/stats/1"),
      env,
      ctx,
    );
    expect(statsRes.status).toBe(200);
    expect(await statsRes.json()).toEqual({ entryId: 1, pv: 1, uv: 1 });
  });

  test("returns 403 MODULE_DISABLED when analytics module is off", async () => {
    const app = createPublicAnalyticsApp();
    const { sqlite, env } = setupTestDb();
    sqlite
      .prepare("UPDATE site_settings SET value_json = ? WHERE key = 'modules.states'")
      .run(JSON.stringify({ analytics: false }));

    const res = await app.fetch(
      new Request("https://rin.example/api/v1/analytics/visit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entryId: 1 }),
      }),
      env,
    );
    expect(res.status).toBe(403);
    const err = (await res.json()) as { error: { code: string } };
    expect(err.error.code).toBe("MODULE_DISABLED");
  });
});
