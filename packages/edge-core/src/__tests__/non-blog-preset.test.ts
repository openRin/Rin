import { describe, expect, it } from "bun:test";
import { definePlugin } from "@openrin/plugin-kernel";
import type { EdgeD1Driver } from "../drivers/d1-driver.ts";
import type { LiveEngineService } from "../live-engine.ts";
import type { StaticEngineService } from "../static-engine.ts";
import { createEdgeApp, createEdgeWorker } from "../worker-shell.ts";
import { createMemoryCache, createTestEdgeD1 } from "./test-helpers.ts";

/**
 * Proves zero business leakage in @openrin/edge-core:
 * A standalone Guestbook + Status app built ONLY on @openrin/edge-core + @openrin/plugin-kernel
 * with zero imports from blog, entries, media, auth, JSX, or markdown.
 */
describe("Non-Blog Preset Proof (Guestbook Worker)", () => {
  it("runs a complete Guestbook app on the empty-shell kernel", async () => {
    const { sqlite, db } = createTestEdgeD1();
    sqlite.exec("CREATE TABLE gb_notes (id INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT NOT NULL)");

    const guestbookPlugin = definePlugin({
      id: "guestbook",
      inject: ["db", "static", "live", "router"],
      apply(ctx) {
        const d1 = ctx.require("db") as EdgeD1Driver;
        const staticEngine = ctx.require("static") as StaticEngineService;
        const live = ctx.require("live") as LiveEngineService;
        const router = ctx.require("router") as {
          post: (
            path: string,
            handler: (c: {
              req: { json: () => Promise<{ text: string }> };
              json: (d: unknown, s?: number) => Response;
            }) => Promise<Response>,
          ) => void;
        };

        ctx.onDispose(
          staticEngine.page({
            pluginId: "guestbook",
            path: "/guestbook",
            tags: () => ["gb:list"],
            async render() {
              const rows = await d1.query<{ text: string }>(
                "SELECT text FROM gb_notes ORDER BY id DESC",
              );
              return `<main><h1>Guestbook</h1><ul>${rows.map((r) => `<li>${r.text}</li>`).join("")}</ul><cf-live name="gb:count"></cf-live></main>`;
            },
          }),
        );

        ctx.onDispose(
          live.fragment("gb:count", {
            cacheable: true,
            maxAge: 5,
            async render() {
              const total = await d1.scalar<number>("SELECT COUNT(*) FROM gb_notes");
              return `<span>${total ?? 0} notes</span>`;
            },
          }),
        );

        router.post("/api/guestbook", async (c) => {
          const body = await c.req.json();
          await d1.exec("INSERT INTO gb_notes (text) VALUES (?)", [body.text]);
          await staticEngine.invalidate("gb:list", { origin: "https://gb.example" });
          return c.json({ ok: true }, 201);
        });
      },
    });

    const app = createEdgeApp({
      plugins: [{ id: "guestbook", load: () => guestbookPlugin }],
      cache: createMemoryCache(),
    });
    const worker = createEdgeWorker(app);

    // 1. Initial static page render
    const page1 = await worker.fetch(new Request("https://gb.example/guestbook"), { DB: db });
    expect(page1.status).toBe(200);
    expect(await page1.text()).toContain("<h1>Guestbook</h1>");

    // 2. Write via API -> invalidates static tag
    const postRes = await worker.fetch(
      new Request("https://gb.example/api/guestbook", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: "First note!" }),
      }),
      { DB: db },
    );
    expect(postRes.status).toBe(201);

    // 3. Re-fetch static page -> updated content
    const page2 = await worker.fetch(new Request("https://gb.example/guestbook"), { DB: db });
    expect(await page2.text()).toContain("<li>First note!</li>");

    // 4. Fetch live fragment
    const liveRes = await worker.fetch(
      new Request("https://gb.example/_live/batch", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: "/guestbook", items: [{ id: "c1", name: "gb:count" }] }),
      }),
      { DB: db },
    );
    const liveJson = (await liveRes.json()) as { items: Array<{ html: string }> };
    expect(liveJson.items[0]?.html).toBe("<span>1 notes</span>");
  });
});
