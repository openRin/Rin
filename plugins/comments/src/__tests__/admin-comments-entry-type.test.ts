import { describe, expect, test } from "bun:test";
import { Router } from "@openrin/contracts/router";
import type { ServerEnv } from "@openrin/server";
import { mapAdminCommentRow } from "../server/mappers.ts";
import { createAdminCommentsRoutes } from "../server/routes-admin.ts";

describe("admin comments entryType", () => {
  test("mapAdminCommentRow preserves page entryType and defaults missing to post", () => {
    const base = {
      id: 1,
      entry_id: 10,
      entry_slug: "about",
      entry_title: "About",
      parent_id: null,
      user_id: null,
      user_display_name: null,
      user_avatar: null,
      guest_name: "Alice",
      guest_email: "a@example.com",
      guest_website: "",
      content: "Nice page",
      status: "approved" as const,
      created_at: "2026-12-19T00:00:00.000Z",
    };

    expect(mapAdminCommentRow({ ...base, entry_type: "page" }).entryType).toBe("page");
    expect(mapAdminCommentRow({ ...base, entry_type: "post" }).entryType).toBe("post");
    expect(mapAdminCommentRow(base).entryType).toBe("post");
  });

  test("GET /v1/admin/comments selects e.type AS entry_type and returns it on items", async () => {
    const executedSql: string[] = [];
    const rawDb = {
      prepare(sql: string) {
        executedSql.push(sql);
        return {
          bind() {
            return this;
          },
          async all() {
            return { results: [] };
          },
          _sql: sql,
        };
      },
      async batch(stmts: Array<{ _sql: string }>) {
        return stmts.map((stmt) => {
          if (stmt._sql.includes("COUNT(*)")) {
            return { results: [{ total: 2 }] };
          }
          return {
            results: [
              {
                id: 2,
                entry_id: 20,
                entry_slug: "hello-world",
                entry_type: "post",
                entry_title: "Hello World",
                parent_id: null,
                user_id: null,
                user_display_name: null,
                user_avatar: null,
                guest_name: "Bob",
                guest_email: "",
                guest_website: "",
                content: "Great post",
                status: "approved",
                created_at: "2026-12-19T01:00:00.000Z",
              },
              {
                id: 1,
                entry_id: 10,
                entry_slug: "about",
                entry_type: "page",
                entry_title: "About",
                parent_id: null,
                user_id: null,
                user_display_name: null,
                user_avatar: null,
                guest_name: "Eve",
                guest_email: "",
                guest_website: "",
                content: "Nice about",
                status: "pending",
                created_at: "2026-12-19T00:00:00.000Z",
              },
            ],
          };
        });
      },
    };

    const app = new Router<ServerEnv>();
    app.use("*", async (c, next) => {
      c.set("rawDb", rawDb as unknown as ServerEnv["Variables"]["rawDb"]);
      c.set("user", {
        id: 1,
        role: "admin",
        permissions: ["comments:moderate"],
      } as unknown as ServerEnv["Variables"]["user"]);
      await next();
    });
    app.route("/", createAdminCommentsRoutes());

    const res = await app.fetch(new Request("http://local/"), {} as ServerEnv["Bindings"]);
    expect(res.status).toBe(200);
    expect(executedSql.some((s) => s.includes("e.type AS entry_type"))).toBe(true);
    const body = (await res.json()) as {
      total: number;
      items: Array<{ id: number; entrySlug: string; entryType?: string }>;
    };
    expect(body.total).toBe(2);
    expect(body.items.map((i) => ({ slug: i.entrySlug, type: i.entryType }))).toEqual([
      { slug: "hello-world", type: "post" },
      { slug: "about", type: "page" },
    ]);
  });
});
