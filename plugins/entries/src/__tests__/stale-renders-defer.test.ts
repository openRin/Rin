import { afterEach, describe, expect, spyOn, test } from "bun:test";
import {
  clearSession,
  invalidateCache,
  setModuleStates,
  setSessionUser,
} from "@openrin/admin-runtime";
import { shouldDeferStaleRendersToMirror } from "../admin/stale-renders-defer.ts";

const MIRROR_STATUS_PATH = "/api/v1/admin/mirror/status";

const spies: Array<{ mockRestore: () => void }> = [];

afterEach(() => {
  for (const spy of spies.splice(0)) {
    spy.mockRestore();
  }
  invalidateCache(MIRROR_STATUS_PATH);
  clearSession();
});

const ADMIN_USER = {
  id: 1,
  username: "admin",
  displayName: "Admin",
  email: "admin@example.com",
  avatarUrl: null,
  role: "admin" as const,
  status: "active" as const,
  createdAt: "2026-01-01T00:00:00.000Z",
};

const AUTHOR_USER = {
  id: 2,
  username: "author",
  displayName: "Author",
  email: "author@example.com",
  avatarUrl: null,
  role: "author" as const,
  status: "active" as const,
  createdAt: "2026-01-01T00:00:00.000Z",
};

describe("StaleRendersBanner mirror deferral", () => {
  test("defers to r2-mirror when admin, r2-mirror enabled, and bucket bound (with cache reuse)", async () => {
    setSessionUser(ADMIN_USER, ["site:manage"]);
    await setModuleStates({ "r2-mirror": true });

    let mirrorCalls = 0;
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes(MIRROR_STATUS_PATH)) {
        mirrorCalls += 1;
        return new Response(JSON.stringify({ bound: true, initialized: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("{}", { status: 404 });
    }) as typeof fetch);
    spies.push(fetchSpy);

    const [first, second] = await Promise.all([
      shouldDeferStaleRendersToMirror(),
      shouldDeferStaleRendersToMirror(),
    ]);
    expect(first).toBe(true);
    expect(second).toBe(true);
    expect(mirrorCalls).toBe(1);

    // Subsequent call within TTL reuses cache without extra fetch
    expect(await shouldDeferStaleRendersToMirror()).toBe(true);
    expect(mirrorCalls).toBe(1);
  });

  test("stays standalone when R2 is unbound, r2-mirror disabled, request fails, or non-admin", async () => {
    let shouldFail = false;
    let bound = false;
    let mirrorCalls = 0;
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async () => {
      mirrorCalls += 1;
      if (shouldFail) {
        return new Response(JSON.stringify({ message: "error" }), {
          status: 500,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ bound }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as unknown as typeof fetch);
    spies.push(fetchSpy);

    // Non-admin author never queries mirror status
    setSessionUser(AUTHOR_USER, []);
    await setModuleStates({ "r2-mirror": true });
    expect(await shouldDeferStaleRendersToMirror()).toBe(false);
    expect(mirrorCalls).toBe(0);

    // Admin with r2-mirror disabled never queries mirror status
    setSessionUser(ADMIN_USER, ["site:manage"]);
    await setModuleStates({ "r2-mirror": false });
    expect(await shouldDeferStaleRendersToMirror()).toBe(false);
    expect(mirrorCalls).toBe(0);

    // Admin with r2-mirror enabled, R2 unbound
    await setModuleStates({ "r2-mirror": true });
    bound = false;
    invalidateCache(MIRROR_STATUS_PATH);
    expect(await shouldDeferStaleRendersToMirror()).toBe(false);
    expect(mirrorCalls).toBe(1);

    // Admin with r2-mirror enabled, mirror status request fails
    shouldFail = true;
    invalidateCache(MIRROR_STATUS_PATH);
    expect(await shouldDeferStaleRendersToMirror()).toBe(false);
    expect(mirrorCalls).toBe(2);
  });
});
