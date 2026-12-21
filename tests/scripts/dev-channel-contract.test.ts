import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { BLOG_PACKAGE_DIRS } from "../../scripts/lib/blog-manifest.ts";

const ROOT = resolve(import.meta.dir, "../..");

describe("rin-template dev-channel contract", () => {
  test("exposes script paths and manifest exports consumed by rin-template deploy.yml", () => {
    expect(existsSync(resolve(ROOT, "scripts/link-local-sdk.ts"))).toBe(true);
    expect(existsSync(resolve(ROOT, "scripts/lib/blog-manifest.ts"))).toBe(true);
    expect(Array.isArray(BLOG_PACKAGE_DIRS)).toBe(true);
    expect(BLOG_PACKAGE_DIRS.length).toBeGreaterThan(0);

    const pkg = JSON.parse(readFileSync(resolve(ROOT, "package.json"), "utf8")) as {
      scripts?: Record<string, string>;
    };
    expect(typeof pkg.scripts?.["blog:build"]).toBe("string");
    expect(pkg.scripts?.["blog:build"]?.length).toBeGreaterThan(0);
  });
});
