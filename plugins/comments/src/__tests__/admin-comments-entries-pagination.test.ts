import "@openrin/blog-core/rbac";
import { describe, expect, test } from "bun:test";
import { Router } from "@openrin/contracts/router";
import type { ServerEnv } from "@openrin/server";
import { createAdminCommentsRoutes } from "../server/routes-admin.ts";

function createAdminEntriesApp(rawDb: unknown) {
  const app = new Router<ServerEnv>();
  app.use("*", async (c, next) => {
    c.set("rawDb", rawDb as ServerEnv["Variables"]["rawDb"]);
    c.set("user", {
      id: 1,
      role: "admin",
      permissions: ["comments:moderate"],
    } as unknown as ServerEnv["Variables"]["user"]);
    await next();
  });
  app.route("/", createAdminCommentsRoutes());
  return app;
}

describe("GET /v1/admin/comments/entries pagination", () => {
  test("bounds unpaginated requests with LIMIT 200 and batches COUNT(DISTINCT entry_id)", async () => {
    const batches: Array<Array<{ sql: string; args: unknown[] }>> = [];
    const rawDb = {
      prepare(sql: string) {
        let args: unknown[] = [];
        return {
          _sql: sql,
          _args: () => args,
          bind(...values: unknown[]) {
            args = values;
            return this;
          },
        };
      },
      async batch(stmts: Array<{ _sql: string; _args: () => unknown[] }>) {
        batches.push(stmts.map((s) => ({ sql: s._sql, args: s._args() })));
        return stmts.map((stmt) => {
          if (stmt._sql.includes("COUNT(DISTINCT entry_id)")) {
            return { results: [{ total: 350 }] };
          }
          return {
            results: [
              {
                entry_id: 42,
                entry_slug: "hello",
                entry_type: "post",
                entry_title: "Hello",
                total_count: 10,
                pending_count: 2,
                approved_count: 8,
                rejected_count: 0,
                latest_comment_at: "2026-12-19T01:00:00.000Z",
              },
            ],
          };
        });
      },
    };

    const app = createAdminEntriesApp(rawDb);
    const res = await app.fetch(new Request("http://local/entries"), {} as ServerEnv["Bindings"]);
    expect(res.status).toBe(200);
    expect(batches).toHaveLength(1);
    expect(batches[0]!).toHaveLength(2);
    expect(batches[0]![0]!.sql).toContain("COUNT(DISTINCT entry_id)");
    expect(batches[0]![1]!.sql).toContain("LIMIT 200");
    expect(batches[0]![1]!.args).toEqual([]);

    const body = (await res.json()) as { items: Array<{ entryId: number }>; total: number };
    expect(body.total).toBe(350);
    expect(body.items).toHaveLength(1);
    expect(body.items[0]!.entryId).toBe(42);
  });

  test("applies limit and offset query parameters when paginated", async () => {
    const batches: Array<Array<{ sql: string; args: unknown[] }>> = [];
    const rawDb = {
      prepare(sql: string) {
        let args: unknown[] = [];
        return {
          _sql: sql,
          _args: () => args,
          bind(...values: unknown[]) {
            args = values;
            return this;
          },
        };
      },
      async batch(stmts: Array<{ _sql: string; _args: () => unknown[] }>) {
        batches.push(stmts.map((s) => ({ sql: s._sql, args: s._args() })));
        return stmts.map((stmt) =>
          stmt._sql.includes("COUNT(DISTINCT entry_id)")
            ? { results: [{ total: 45 }] }
            : { results: [] },
        );
      },
    };

    const app = createAdminEntriesApp(rawDb);
    const res = await app.fetch(
      new Request("http://local/entries?limit=20&offset=20"),
      {} as ServerEnv["Bindings"],
    );
    expect(res.status).toBe(200);
    expect(batches).toHaveLength(1);
    expect(batches[0]![1]!.sql).toContain("LIMIT ? OFFSET ?");
    expect(batches[0]![1]!.args).toEqual([20, 20]);

    const body = (await res.json()) as { items: unknown[]; total: number };
    expect(body.total).toBe(45);
    expect(body.items).toEqual([]);
  });

  test("falls back to aggregate query when v_comment_entry_summaries view is missing", async () => {
    let calls = 0;
    const rawDb = {
      prepare(sql: string) {
        let args: unknown[] = [];
        return {
          _sql: sql,
          _args: () => args,
          bind(...values: unknown[]) {
            args = values;
            return this;
          },
        };
      },
      async batch(stmts: Array<{ _sql: string; _args: () => unknown[] }>) {
        calls += 1;
        if (stmts.some((s) => s._sql.includes("v_comment_entry_summaries"))) {
          throw new Error("no such view: v_comment_entry_summaries");
        }
        return stmts.map((stmt) =>
          stmt._sql.includes("COUNT(DISTINCT entry_id)")
            ? { results: [{ total: 5 }] }
            : { results: [] },
        );
      },
    };

    const app = createAdminEntriesApp(rawDb);
    const res = await app.fetch(
      new Request("http://local/entries?limit=10&offset=0"),
      {} as ServerEnv["Bindings"],
    );
    expect(res.status).toBe(200);
    expect(calls).toBe(2);
    const body = (await res.json()) as { items: unknown[]; total: number };
    expect(body.total).toBe(5);
    expect(body.items).toEqual([]);
  });
});
