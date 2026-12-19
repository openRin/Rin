import { describe, expect, test } from "bun:test";
import { hasPermission } from "@openrin/core";

describe("blog RBAC cold-start registration", () => {
  test("importing worker-hooks registers all blog permissions for admin without loading entries plugin", async () => {
    await import("../../worker-hooks.ts");
    expect(hasPermission("admin", "comments:moderate")).toBe(true);
    expect(hasPermission("admin", "friends:manage")).toBe(true);
    expect(hasPermission("admin", "entries:manage:any")).toBe(true);
    expect(hasPermission("admin", "moments:manage:any")).toBe(true);
    expect(hasPermission("admin", "analytics:view")).toBe(true);
    expect(hasPermission("admin", "importer:run")).toBe(true);
    expect(hasPermission("member", "comments:moderate")).toBe(false);
  });

  test("importing comments plugin server registers comments:moderate", async () => {
    await import("../../plugins/comments/src/server.ts");
    expect(hasPermission("admin", "comments:moderate")).toBe(true);
  });
});
