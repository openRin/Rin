import { describe, expect, test } from "bun:test";
import { deleteCookie, getCookie, Router, setCookie } from "../router.ts";

describe("@openrin/server Micro-Fetch Router", () => {
  test("routes params, wildcards, middlewares, cookies, and notFound/onError", async () => {
    const app = new Router<{ Bindings: { TOKEN: string }; Variables: { trace: string[] } }>();

    app.use("*", async (c, next) => {
      c.set("trace", ["mw1"]);
      await next();
      c.header("X-After", "yes");
    });

    app.get("/users/:id", (c) => {
      const trace = c.get("trace");
      setCookie(c, "sid", "abc", { path: "/", httpOnly: true, sameSite: "Lax" });
      return c.json({ id: c.req.param("id"), q: c.req.query("q"), trace, tok: c.env.TOKEN });
    });

    app.get("/cookies", (c) => {
      deleteCookie(c, "sid", { path: "/" });
      return c.json({ sid: getCookie(c, "sid") });
    });

    app.get("/boom", () => {
      throw new Error("kaboom");
    });

    app.notFound((c) => c.json({ error: "nope" }, 404));
    app.onError((err, c) => c.json({ error: err.message }, 500));

    const r1 = await app.request("/users/42?q=hi", undefined, { TOKEN: "secret" });
    expect(r1.status).toBe(200);
    expect(r1.headers.get("X-After")).toBe("yes");
    expect(r1.headers.get("Set-Cookie")).toContain("sid=abc");
    expect(await r1.json()).toEqual({ id: "42", q: "hi", trace: ["mw1"], tok: "secret" });

    const r2 = await app.request("/cookies", { headers: { Cookie: "sid=xyz" } });
    expect(await r2.json()).toEqual({ sid: "xyz" });
    expect(r2.headers.get("Set-Cookie")).toContain("Max-Age=0");

    const r3 = await app.request("/missing");
    expect(r3.status).toBe(404);
    expect(await r3.json()).toEqual({ error: "nope" });

    const r4 = await app.request("/boom");
    expect(r4.status).toBe(500);
    expect(await r4.json()).toEqual({ error: "kaboom" });
  });

  test("supports route() and lazy() mounting without prefix collisions", async () => {
    const app = new Router();
    let loads = 0;

    app.use("*", async (c, next) => {
      await next();
      c.header("X-Root", "1");
    });

    app.lazy("/v1/admin", async () => {
      loads += 1;
      const sub = new Router();
      sub.get("/", (c) => c.json({ root: true }));
      sub.get("/stats", (c) => c.json({ stats: true }));
      return sub;
    });

    app.get("/v1/admin2", (c) => c.json({ admin2: true }));

    expect(loads).toBe(0);
    const r0 = await app.request("/v1/admin2");
    expect(loads).toBe(0);
    expect(await r0.json()).toEqual({ admin2: true });

    const r1 = await app.request("/v1/admin");
    expect(loads).toBe(1);
    expect(r1.headers.get("X-Root")).toBe("1");
    expect(await r1.json()).toEqual({ root: true });

    const r2 = await app.request("/v1/admin/stats");
    expect(loads).toBe(1);
    expect(await r2.json()).toEqual({ stats: true });
  });
});
