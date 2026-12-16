import { describe, expect, test } from "bun:test";
import { extractDeployedUrl } from "../deploy-cf.ts";

describe("deploy-cf extractDeployedUrl", () => {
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
});
