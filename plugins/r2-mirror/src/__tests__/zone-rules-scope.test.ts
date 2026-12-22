import { describe, expect, test } from "bun:test";
import {
  buildMirrorZoneCacheRule,
  buildMirrorZoneTransformRules,
  ensureMirrorZoneRules,
} from "../deploy/lib-r2-zone-rules.ts";

describe("r2-mirror zone rule host scoping", () => {
  test("preserves rules belonging to other Rin sites on the same zone while replacing matching hosts", async () => {
    const siteARules = [
      ...buildMirrorZoneTransformRules(["a.example.com"]),
      buildMirrorZoneCacheRule(["a.example.com"]),
    ];
    const customRule = {
      description: "Manual WAF rewrite",
      expression: '(http.host eq "b.example.com")',
      action: "rewrite",
      action_parameters: {},
      enabled: true,
    };

    const writtenBodies: Record<string, Array<{ description?: string; expression?: string }>> = {};
    const fetchMock = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const phase = url.includes("http_request_transform")
        ? "http_request_transform"
        : "http_request_cache_settings";
      if (!init?.method || init.method === "GET") {
        const existing =
          phase === "http_request_transform"
            ? [...siteARules.slice(0, 2), customRule]
            : [siteARules[2]!];
        return new Response(JSON.stringify({ result: { rules: existing } }), { status: 200 });
      }
      writtenBodies[phase] = (
        JSON.parse(String(init.body)) as {
          rules: Array<{ description?: string; expression?: string }>;
        }
      ).rules;
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    }) as typeof fetch;

    await ensureMirrorZoneRules({
      zoneId: "zone-1",
      apiToken: "tok",
      domains: ["b.example.com"],
      fetchImpl: fetchMock,
    });

    const transformRules = writtenBodies.http_request_transform ?? [];
    expect(transformRules.some((r) => String(r.expression).includes("a.example.com"))).toBe(true);
    expect(transformRules.some((r) => r.description === "Manual WAF rewrite")).toBe(true);
    expect(transformRules.some((r) => String(r.expression).includes("b.example.com"))).toBe(true);

    const cacheRules = writtenBodies.http_request_cache_settings ?? [];
    expect(cacheRules.filter((r) => String(r.expression).includes("a.example.com"))).toHaveLength(
      1,
    );
    expect(cacheRules.filter((r) => String(r.expression).includes("b.example.com"))).toHaveLength(
      1,
    );
  });
});
