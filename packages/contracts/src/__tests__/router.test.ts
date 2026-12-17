import { describe, expect, test } from "bun:test";
import { Router } from "../router.ts";

describe("Micro-Fetch Router", () => {
  test("handles nested mounts, overlapping mount prefixes, and middleware order", async () => {
    const root = new Router();
    const trace: string[] = [];

    root.use("*", async (c, next) => {
      trace.push("root-mw-before");
      c.header("X-Root", "1");
      await next();
      c.header("X-After", "done");
      trace.push("root-mw-after");
    });

    const mountA = new Router();
    mountA.get("/first", (c) => c.json({ from: "A" }));

    const mountB = new Router();
    mountB.get("/second/:id", (c) => c.json({ from: "B", id: c.req.param("id") }));

    const api = new Router();
    api.route("/v1/plugins", mountA);
    api.route("/v1/plugins", mountB);
    root.route("/api", api);

    const res = await root.fetch(
      new Request("http://localhost/api/v1/plugins/second/hello%20world"),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("X-Root")).toBe("1");
    expect(res.headers.get("X-After")).toBe("done");
    expect(await res.json()).toEqual({ from: "B", id: "hello world" });
    expect(trace).toEqual(["root-mw-before", "root-mw-after"]);
  });

  test("handles immutable Response headers, query params, wildcards, and sync/async beforeDispatch", async () => {
    const app = new Router();
    let bdCount = 0;
    app.beforeDispatch(() => {
      bdCount++;
    });
    app.use("*", async (c, next) => {
      await next();
      c.header("X-Immutable-Test", "ok");
    });
    app.get("/redirect", () => Response.redirect("https://example.com/", 302));
    app.get("/files/*", (c) => c.json({ path: c.req.path, q: c.req.query("v") }));

    const r1 = await app.fetch(new Request("http://localhost/redirect"));
    expect(r1.status).toBe(302);
    expect(r1.headers.get("X-Immutable-Test")).toBe("ok");

    const r2 = await app.fetch(new Request("http://localhost/files/a/b/c?v=42"));
    expect(r2.status).toBe(200);
    expect(await r2.json()).toEqual({ path: "/files/a/b/c", q: "42" });
    expect(bdCount).toBe(2);
  });

  test("preserves declaration order when all() precedes method-specific static route across cold and warm hits", async () => {
    const app = new Router();
    app.all("/foo", (c) => c.text("all"));
    app.get("/foo", (c) => c.text("get"));

    for (let i = 0; i < 4; i++) {
      const res = await app.fetch(new Request("http://localhost/foo"));
      expect(await res.text()).toBe("all");
    }
  });
});
