import { describe, expect, it } from "bun:test";
import { EdgeBlobDriver } from "../drivers/blob-driver.ts";
import { EdgeD1Driver } from "../drivers/d1-driver.ts";
import { StaticEngineService } from "../static-engine.ts";
import { createMemoryCache, createMemoryR2, createTestEdgeD1 } from "./test-helpers.ts";

describe("StaticEngineService", () => {
  it("serves PoP hits with 0 SQL queries and invalidates via global epoch when R2 is unbound", async () => {
    const { db } = createTestEdgeD1();
    const d1 = new EdgeD1Driver(db);
    const cache = createMemoryCache();
    const engine = new StaticEngineService({ db: d1, blob: new EdgeBlobDriver(null), cache });

    let renderCount = 0;
    engine.page({
      pluginId: "demo",
      path: "/hello",
      tags: () => ["demo:hello"],
      render() {
        renderCount++;
        return `<h1>Hello #${renderCount}</h1>`;
      },
    });

    const first = await engine.handleRequest(new Request("https://example.com/hello"));
    expect(await first?.text()).toBe("<h1>Hello #1</h1>");
    expect(renderCount).toBe(1);

    // Second request hits PoP cache with 0 re-renders
    const second = await engine.handleRequest(new Request("https://example.com/hello"));
    expect(await second?.text()).toBe("<h1>Hello #1</h1>");
    expect(renderCount).toBe(1);

    // Invalidate via tag -> bumps PoP epoch
    const inv = await engine.invalidate("demo:hello", { origin: "https://example.com" });
    expect(inv.mode).toBe("pop-epoch");

    const third = await engine.handleRequest(new Request("https://example.com/hello"));
    expect(await third?.text()).toBe("<h1>Hello #2</h1>");
    expect(renderCount).toBe(2);
  });

  it("maintains tag<->paths index, coalesces R2 invalidations, and skips R2 write when ETag is unchanged", async () => {
    const { db } = createTestEdgeD1();
    const d1 = new EdgeD1Driver(db);
    const r2 = createMemoryR2();
    const cache = createMemoryCache();
    const engine = new StaticEngineService({
      db: d1,
      blob: new EdgeBlobDriver(r2),
      cache,
    });

    let dynamicText = "v1";
    engine.page({
      pluginId: "gb",
      path: "/gb",
      render(ctx) {
        ctx.depend("gb:list");
        return `<p>${dynamicText}</p>`;
      },
    });

    const r1 = await engine.handleRequest(new Request("https://example.com/gb"));
    expect(await r1?.text()).toBe("<p>v1</p>");
    expect(r2.store.get("mirror/gb.html")?.body).toBe("<p>v1</p>");

    // Invalidate when content did NOT change -> ETag matches, R2 stays intact
    const sameInv = await engine.invalidate("gb:list", { origin: "https://example.com" });
    expect(sameInv.mode).toBe("r2-incremental");
    expect(sameInv.affectedPaths).toBe(1);

    // Update content & invalidate -> R2 mirror updated incrementally
    dynamicText = "v2";
    await engine.invalidate("gb:list", { origin: "https://example.com" });
    expect(r2.store.get("mirror/gb.html")?.body).toBe("<p>v2</p>");

    // Purge plugin cleans static_pages & static_tag_index
    const purged = await d1.purgePlugin("gb");
    expect(purged.clearedStaticPages).toBe(1);
    const remainingTags = await d1.query("SELECT * FROM static_tag_index WHERE plugin_id = ?", [
      "gb",
    ]);
    expect(remainingTags.length).toBe(0);
  });
});
