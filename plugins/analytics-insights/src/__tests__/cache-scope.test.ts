import { describe, expect, test } from "bun:test";
import { Router } from "@openrin/contracts/router";
import type { ServerEnv } from "@openrin/server";
import { createAnalyticsInsightsRoutes } from "../server/routes.ts";

describe("analytics-insights cache scope", () => {
  test("emits X-Rin-Cache-Scope: none on mutating POST /compact route", async () => {
    const root = new Router<ServerEnv>();
    root.use("*", async (c, next) => {
      c.set("user", { id: 1, username: "admin", role: "admin" } as never);
      c.set("rawDb", {
        prepare: () => ({
          bind() {
            return this;
          },
          first: async () => null,
          all: async () => ({ results: [] }),
          run: async () => ({ meta: { changes: 0 } }),
        }),
        batch: async () => [],
      } as never);
      await next();
    });
    root.route("/v1/plugins/analytics-insights", createAnalyticsInsightsRoutes());

    const res = await root.fetch(
      new Request("https://rin.example/v1/plugins/analytics-insights/compact", { method: "POST" }),
      {} as never,
    );
    expect(res.headers.get("X-Rin-Cache-Scope")).toBe("none");
  });
});
