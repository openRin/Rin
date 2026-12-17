import { describe, expect, test } from "bun:test";
import {
  extractDeployedUrl,
  isD1PermissionError,
  resolveD1DatabaseIdFromBindings,
  resolveD1Location,
  resolveDeployTargetNames,
  resolveQueueName,
} from "../deploy-cf.ts";

describe("deploy-cf helpers", () => {
  test("prefers matching workers.dev URL and escapes regex metacharacters", () => {
    const out = `
Deployed rin.v2 triggers (1.20 sec)
  https://other-worker.acct.workers.dev
  https://rin.v2.acct.workers.dev
`;
    expect(extractDeployedUrl(out, "rin.v2")).toBe("https://rin.v2.acct.workers.dev");
  });

  test("falls back to custom domain URLs when workers.dev is disabled", () => {
    const outWithUrl = `
Deployed rin-next triggers (0.95 sec)
  https://blog.example.com/*
`;
    expect(extractDeployedUrl(outWithUrl, "rin-next")).toBe("https://blog.example.com");

    const outWithCustomDomain = `
Deployed rin-next triggers (0.95 sec)
  blog.example.com (custom domain)
`;
    expect(extractDeployedUrl(outWithCustomDomain, "rin-next")).toBe("https://blog.example.com");
  });

  test("resolveDeployTargetNames prefers env overrides, then wrangler.jsonc, then defaults", () => {
    expect(resolveDeployTargetNames({}, {})).toEqual({
      workerName: "rin-next",
      dbName: "rin-next",
    });
    expect(
      resolveDeployTargetNames(
        { name: "my-blog", d1_databases: [{ binding: "DB", database_name: "my-blog-db" }] },
        {},
      ),
    ).toEqual({ workerName: "my-blog", dbName: "my-blog-db" });
    expect(
      resolveDeployTargetNames(
        { name: "my-blog", d1_databases: [{ binding: "DB", database_name: "my-blog-db" }] },
        { WORKER_NAME: "override-w", DB_NAME: "override-db" },
      ),
    ).toEqual({ workerName: "override-w", dbName: "override-db" });
  });

  test("resolveD1DatabaseIdFromBindings extracts DB uuid from remote worker bindings", () => {
    expect(
      resolveD1DatabaseIdFromBindings([
        { type: "r2_bucket", name: "MEDIA_BUCKET", bucket_name: "media" },
        { type: "d1", name: "DB", id: "11111111-2222-3333-4444-555555555555" },
      ]),
    ).toBe("11111111-2222-3333-4444-555555555555");
    expect(resolveD1DatabaseIdFromBindings([{ type: "d1", name: "OTHER", id: "abc" }])).toBeNull();
  });

  test("isD1PermissionError detects Cloudflare auth/permission failures", () => {
    expect(isD1PermissionError(new Error("Authentication error [code: 10000]"))).toBe(true);
    expect(isD1PermissionError(new Error("Command failed (1): wrangler d1 list"))).toBe(false);
  });

  test("resolveD1Location defaults to apac, honors env overrides, and rejects invalid regions", () => {
    expect(resolveD1Location({})).toBe("apac");
    expect(resolveD1Location({ D1_LOCATION: "wnam" })).toBe("wnam");
    expect(resolveD1Location({ DB_LOCATION: "WEUR" })).toBe("weur");
    expect(() => resolveD1Location({ D1_LOCATION: "invalid-region" })).toThrow();
  });

  test("resolveQueueName prefers QUEUE_NAME env, then wrangler.jsonc, then <workerName>-tasks", () => {
    expect(resolveQueueName({}, "rin-next", {})).toBe("rin-next-tasks");
    expect(
      resolveQueueName(
        { queues: { producers: [{ queue: "custom-q", binding: "TASK_QUEUE" }] } },
        "rin-next",
        {},
      ),
    ).toBe("custom-q");
    expect(
      resolveQueueName(
        { queues: { producers: [{ queue: "custom-q", binding: "TASK_QUEUE" }] } },
        "rin-next",
        { QUEUE_NAME: "override-q" },
      ),
    ).toBe("override-q");
  });
});
