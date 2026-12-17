import { describe, expect, it } from "bun:test";
import { LiveEngineService } from "../live-engine.ts";

describe("LiveEngineService (<cf-live>)", () => {
  it("serves boot script, sanitizes Mode A fragments, and handles disabled fragments gracefully", async () => {
    const live = new LiveEngineService();

    const disposeStats = live.fragment("gb:stats", {
      cacheable: true,
      maxAge: 20,
      render({ params }) {
        return `<span onclick="alert(1)">Count:${String(params.topic ?? "all")}</span><script>evil()</script>`;
      },
    });
    const disposeIsland = live.island("gb/form", "/_live/islands/gb-form.js");

    const bootRes = await live.handleRequest(new Request("https://example.com/_live/boot.js"));
    expect(bootRes?.status).toBe(200);
    expect(await bootRes?.text()).toContain("cf-live");
    expect(live.getIslandUrl("gb/form")).toBe("/_live/islands/gb-form.js");

    // Batch request with 1 active + 1 disabled fragment
    const batchRes = await live.handleRequest(
      new Request("https://example.com/_live/batch", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          url: "/gb",
          items: [
            { id: "l0", name: "gb:stats", params: { topic: "news" } },
            { id: "l1", name: "unknown:slot" },
          ],
        }),
      }),
    );
    expect(batchRes?.status).toBe(200);
    const payload = (await batchRes?.json()) as {
      items: Array<{ id: string; status: string; html?: string }>;
    };
    expect(payload.items[0]?.status).toBe("ok");
    expect(payload.items[0]?.html).toContain("Count:news");
    expect(payload.items[0]?.html).not.toContain("<script>");
    expect(payload.items[0]?.html).not.toContain("<span");
    expect(payload.items[0]?.html).toContain("&lt;span");
    expect(payload.items[1]?.status).toBe("disabled");

    // Public cacheable GET /_live/f
    const encoded = btoa(JSON.stringify({ url: "/gb", items: [{ id: "l0", name: "gb:stats" }] }))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    const getRes = await live.handleRequest(
      new Request(`https://example.com/_live/f?b=${encoded}`),
    );
    expect(getRes?.headers.get("cache-control")).toBe("public, max-age=20, s-maxage=20");

    // Dispose cleans up fragments and islands
    disposeStats();
    disposeIsland();
    expect(live.listFragments().length).toBe(0);
    expect(live.getIslandUrl("gb/form")).toBeUndefined();
  });

  it("supports custom sanitizeHtml hook for Mode A fragments", async () => {
    const live = new LiveEngineService({
      sanitizeHtml: (raw) =>
        raw.replace(/<script[\s\S]*?<\/script>/gi, "").replace(/\son\w+="[^"]*"/gi, ""),
    });
    live.fragment("gb:custom", {
      render: () => `<span onclick="alert(1)">Safe</span><script>evil()</script>`,
    });
    const res = await live.handleRequest(
      new Request("https://example.com/_live/batch", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: "/gb", items: [{ id: "l0", name: "gb:custom" }] }),
      }),
    );
    const payload = (await res?.json()) as {
      items: Array<{ id: string; status: string; html?: string }>;
    };
    expect(payload.items[0]?.html).toBe("<span>Safe</span>");
  });
});
