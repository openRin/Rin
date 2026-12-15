import { describe, expect, test } from "bun:test";
import type { RinEnv } from "@openrin/server";
import worker from "../../worker.ts";

describe("Embedded Admin SPA fallback", () => {
  test("serves /admin/modules?gh_app=created with 200 SPA HTML instead of 307 /admin/index.html redirect", async () => {
    const env = {
      DB: {} as D1Database,
      ASSETS: {
        async fetch(input: RequestInfo | URL) {
          const url = new URL(
            typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url,
          );
          if (url.pathname === "/admin/index.html") {
            return new Response(null, { status: 307, headers: { Location: "/admin/" } });
          }
          if (url.pathname === "/admin/") {
            return new Response("<!doctype html><html><body>Admin SPA</body></html>", {
              status: 200,
              headers: { "Content-Type": "text/html; charset=utf-8" },
            });
          }
          return new Response("Not Found", { status: 404 });
        },
      } as Fetcher,
    } satisfies RinEnv;

    const res = await worker.fetch(
      new Request("https://rin.example/admin/modules?gh_app=created"),
      env,
      {} as ExecutionContext,
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Admin SPA");
  });
});
