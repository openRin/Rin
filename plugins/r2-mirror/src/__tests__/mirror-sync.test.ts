import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { getAdminPluginHost, onApiResponse, refreshSystemNotices } from "@openrin/admin-runtime";
import type { RinEnv } from "@openrin/server";
import { toast } from "@openrin/ui";
import {
  loadMirrorStatus,
  markMirrorNeedsRebuild,
  resetMirrorSyncForTest,
  setInitialMirrorStatus,
  triggerMirrorSync,
  useMirrorSync,
} from "../admin/use-mirror-sync.ts";
import { classifyMirrorMutation, parseCacheScopeHeader } from "../mirror/paths.ts";
import { prepareMirrorPlan } from "../mirror/plan.ts";
import { MANIFEST_KEY, MIRROR_DIRTY_KEY } from "../mirror/types.ts";
import { handleMirrorAfterApiMutation } from "../server/mirror-hooks.ts";
import { processMirrorSyncMessages } from "../server/mirror-queue.ts";

const spies: Array<{ mockRestore: () => void }> = [];

afterEach(() => {
  for (const spy of spies.splice(0)) {
    spy.mockRestore();
  }
  resetMirrorSyncForTest();
});

describe("r2-mirror sync", () => {
  test("markMirrorNeedsRebuild sets needsRebuild once and deduplicates repeated toasts", () => {
    const toastSpy = spyOn(toast, "info").mockImplementation(() => "" as never);
    spies.push(toastSpy);

    setInitialMirrorStatus({
      bound: true,
      bindingName: "SITE_BUCKET",
      initialized: false,
      pageCount: 0,
      epoch: 1,
      siteOrigin: "https://blog.example",
      job: null,
    });
    markMirrorNeedsRebuild();
    expect(useMirrorSync().mirrorStatus.value?.needsRebuild).toBeUndefined();
    expect(toastSpy).toHaveBeenCalledTimes(0);

    setInitialMirrorStatus({
      bound: true,
      bindingName: "SITE_BUCKET",
      initialized: true,
      pageCount: 5,
      epoch: 2,
      siteOrigin: "https://blog.example",
      job: null,
      needsRebuild: false,
    });
    markMirrorNeedsRebuild();
    markMirrorNeedsRebuild();
    expect(useMirrorSync().mirrorStatus.value?.needsRebuild).toBe(true);
    expect(toastSpy).toHaveBeenCalledTimes(1);
  });

  test("admin:refresh-notices triggers loadMirrorStatus only for admins", async () => {
    let mirrorCalls = 0;
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/api/v1/admin/mirror/status")) {
        mirrorCalls += 1;
        return new Response(
          JSON.stringify({
            bound: true,
            bindingName: "SITE_BUCKET",
            initialized: false,
            pageCount: 0,
            epoch: 1,
            siteOrigin: "https://blog.example",
            job: null,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ applied: [], pending: ["0004_extra.sql"], total: 1 }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch);
    spies.push(fetchSpy);

    const disposeNotice = getAdminPluginHost().kernel.events.on(
      "admin:refresh-notices",
      async ({ isAdmin, force }) => {
        if (isAdmin) await loadMirrorStatus(force);
      },
    );
    const disposeResp = onApiResponse((res) => {
      if (res.headers.get("X-Rin-Mirror-Rebuild-Required") === "1") {
        markMirrorNeedsRebuild();
      }
    });

    try {
      await refreshSystemNotices(false, true);
      expect(mirrorCalls).toBe(0);

      await refreshSystemNotices(true, true);
      expect(mirrorCalls).toBe(1);
      expect(useMirrorSync().mirrorStatus.value?.initialized).toBe(false);
    } finally {
      disposeNotice();
      disposeResp();
    }
  });

  test("loadMirrorStatus dedupes concurrent requests, caches within TTL, and invalidates on sync", async () => {
    let statusCalls = 0;
    let syncCalls = 0;
    const toastSpy = spyOn(toast, "success").mockImplementation(() => "" as never);
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/api/v1/admin/mirror/sync")) {
        syncCalls += 1;
        return new Response(
          JSON.stringify({
            ok: true,
            scope: "full",
            written: 4,
            deleted: 0,
            purged: 0,
            durationMs: 25,
            background: false,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      statusCalls += 1;
      return new Response(
        JSON.stringify({
          bound: true,
          bindingName: "SITE_BUCKET",
          initialized: true,
          pageCount: statusCalls === 1 ? 3 : 4,
          epoch: statusCalls,
          siteOrigin: "https://blog.example",
          job: null,
          needsRebuild: false,
          dirtyUpdatedAt: null,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch);
    spies.push(toastSpy, fetchSpy);

    const [a, b] = await Promise.all([loadMirrorStatus(), loadMirrorStatus()]);
    expect(statusCalls).toBe(1);
    expect(a?.pageCount).toBe(3);
    expect(b?.pageCount).toBe(3);

    const cached = await loadMirrorStatus();
    expect(statusCalls).toBe(1);
    expect(cached?.pageCount).toBe(3);

    await triggerMirrorSync();
    expect(syncCalls).toBe(1);
    expect(statusCalls).toBe(2);
    expect(useMirrorSync().mirrorStatus.value?.pageCount).toBe(4);
  });

  test("parseCacheScopeHeader parses single and multi-entry entry/comment scopes", () => {
    expect(parseCacheScopeHeader("entry:42")).toEqual({ scope: "entry", entryId: 42 });
    expect(parseCacheScopeHeader("entry:1,2,1")).toEqual({ scope: "entry", entryIds: [1, 2] });
    expect(parseCacheScopeHeader("comment:7")).toEqual({ scope: "comment", entryId: 7 });
    expect(parseCacheScopeHeader("comment:3,8,3")).toEqual({ scope: "comment", entryIds: [3, 8] });
    expect(parseCacheScopeHeader("friends")).toEqual({ scope: "friends" });
    expect(parseCacheScopeHeader("none")).toEqual({ scope: "none" });
    expect(parseCacheScopeHeader("full")).toEqual({ scope: "full" });
    // Empty or invalid ID lists must resolve to no-op ("none") rather than escalating to full rebuilds.
    expect(parseCacheScopeHeader("comment:")).toEqual({ scope: "none" });
    expect(parseCacheScopeHeader("comment:0,-1,abc")).toEqual({ scope: "none" });
    expect(parseCacheScopeHeader("entry:")).toEqual({ scope: "none" });
    expect(parseCacheScopeHeader("media:")).toEqual({ scope: "none" });
    expect(parseCacheScopeHeader("tag:")).toEqual({ scope: "none" });
  });

  test("empty comment/entry/plugin mirror hints are safe no-ops and never escalate to full rebuild", async () => {
    const stored = new Map<string, string>([
      [
        MANIFEST_KEY,
        JSON.stringify({
          epoch: 1,
          keys: ["index.html", "post/hello/index.html"],
          entryKeys: { "1": ["post/hello/index.html"] },
        }),
      ],
    ]);
    const queued: unknown[] = [];
    const bucket = {
      get: async (key: string) => {
        const val = stored.get(key);
        return val !== undefined ? { text: async () => val } : null;
      },
      put: async (key: string, val: string) => {
        stored.set(key, String(val));
      },
      delete: async (key: string) => {
        stored.delete(key);
      },
    } as unknown as R2Bucket;
    const settingsRows = [
      {
        key: "i18n.config",
        value_json: JSON.stringify({ defaultLocale: "en", enabledLocales: ["en"] }),
      },
      { key: "site.page_size", value_json: JSON.stringify(10) },
      { key: "modules.states", value_json: JSON.stringify({}) },
    ];
    const db = {
      prepare(sql: string) {
        return {
          _sql: sql,
          bind() {
            return this;
          },
          async all() {
            if (sql.includes("FROM site_settings")) return { results: settingsRows };
            return { results: [] };
          },
        };
      },
      async batch(stmts: Array<{ _sql: string }>) {
        return stmts.map((stmt) => {
          if (stmt._sql.includes("FROM site_settings")) return { results: settingsRows };
          if (stmt._sql.includes("FROM entries WHERE id IN")) {
            return { results: [{ id: 1, slug: "hello", type: "post" }] };
          }
          return { results: [] };
        });
      },
    } as unknown as D1Database;
    const env = {
      DB: db,
      SITE_BUCKET: bucket,
      TASK_QUEUE: {
        send: async (msg: unknown) => {
          queued.push(msg);
        },
      },
    } as unknown as RinEnv;

    expect(await prepareMirrorPlan(env, { scope: "comment" })).toBeNull();
    expect(await prepareMirrorPlan(env, { scope: "comment", entryIds: [] })).toBeNull();
    expect(await prepareMirrorPlan(env, { scope: "entry" })).toBeNull();
    expect(await prepareMirrorPlan(env, { scope: "entry", entryIds: [] })).toBeNull();
    expect(await prepareMirrorPlan(env, { scope: "plugin" })).toBeNull();

    // Legitimate comment:<id> continues to produce an incremental comment plan.
    const validCommentPlan = await prepareMirrorPlan(env, { scope: "comment", entryId: 1 });
    expect(validCommentPlan).not.toBeNull();
    expect(validCommentPlan?.scope).toBe("comment");
    expect(validCommentPlan?.pathsToWrite).toEqual(["/post/hello"]);

    // Hooks and queue skip empty resource scopes without marking dirty or queuing.
    for (const tc of [
      { pathname: "/api/v1/admin/comments/batch", cacheScopeHeader: "comment:" },
      { pathname: "/api/v1/admin/comments/batch", cacheScopeHeader: null },
      { pathname: "/api/v1/admin/entries/batch", cacheScopeHeader: "entry:" },
      { pathname: "/api/v1/admin/categories/1", cacheScopeHeader: "media:" },
    ]) {
      const res = await handleMirrorAfterApiMutation({
        request: new Request(`https://blog.example${tc.pathname}`, { method: "POST" }),
        env,
        pathname: tc.pathname,
        method: "POST",
        origin: "https://blog.example",
        cacheScopeHeader: tc.cacheScopeHeader,
        parsedBody: null,
        response: new Response(JSON.stringify({ ok: true }), { status: 200 }),
      });
      expect(res.headers.get("X-Rin-Mirror-Rebuild-Required")).toBeNull();
      expect(stored.has(MIRROR_DIRTY_KEY)).toBe(false);
    }
    expect(queued).toHaveLength(0);

    let acked = 0;
    await processMirrorSyncMessages(
      [
        {
          body: {
            type: "mirror:sync",
            data: {
              origin: "https://blog.example",
              pathname: "/api/v1/admin/comments/batch",
              method: "POST",
              cacheScopeHeader: "comment:",
            },
          },
          ack() {
            acked += 1;
          },
          retry() {
            throw new Error("should not retry empty comment scope");
          },
        } as unknown as Message<unknown>,
      ],
      env,
    );
    expect(acked).toBe(1);
    expect(queued).toHaveLength(0);
  });

  test("scoped friend/comment/batch/unknown mutations never mark dirty while site-wide routes do", async () => {
    const createMockEnv = () => {
      const stored = new Map<string, string>();
      const queued: unknown[] = [];
      const bucket = {
        get: async (key: string) => {
          const val = stored.get(key);
          return val !== undefined ? { text: async () => val } : null;
        },
        put: async (key: string, val: string) => {
          stored.set(key, String(val));
        },
        delete: async (key: string) => {
          stored.delete(key);
        },
        head: async () => null,
        list: async () => ({ objects: [], truncated: false, delimitedPrefixes: [] }),
        createMultipartUpload: async () => ({}),
      } as unknown as R2Bucket;
      const queue = {
        send: async (msg: unknown) => {
          queued.push(msg);
        },
        sendBatch: async () => {},
      } as unknown as Queue<unknown>;
      const env = {
        DB: { prepare: () => ({}), batch: async () => [] } as unknown as D1Database,
        SITE_BUCKET: bucket,
        TASK_QUEUE: queue,
      } as unknown as RinEnv;
      return { env, stored, queued };
    };

    // 1. Friends rejection via declarative resource and legacy admin route -> incremental "friends", never dirty
    expect(
      classifyMirrorMutation("/api/v1/admin/resources/friends/links/actions/reject", "POST", null),
    ).toEqual({ scope: "friends" });
    expect(classifyMirrorMutation("/api/v1/admin/friends/12", "PATCH", null)).toEqual({
      scope: "friends",
    });
    expect(
      classifyMirrorMutation("/api/v1/admin/resources/moments/items/3", "PATCH", null),
    ).toEqual({ scope: "moments" });

    for (const pathname of [
      "/api/v1/admin/resources/friends/links/actions/reject",
      "/api/v1/admin/friends/12",
    ]) {
      const { env, stored, queued } = createMockEnv();
      const res = await handleMirrorAfterApiMutation({
        request: new Request(`https://blog.example${pathname}`, { method: "POST" }),
        env,
        pathname,
        method: "POST",
        origin: "https://blog.example",
        cacheScopeHeader: null,
        parsedBody: null,
        response: new Response(JSON.stringify({ ok: true }), { status: 200 }),
      });
      expect(res.headers.get("X-Rin-Mirror-Rebuild-Required")).toBeNull();
      expect(stored.has(MIRROR_DIRTY_KEY)).toBe(false);
      expect(queued).toHaveLength(1);
    }

    // 2. Comment moderation, batch comment moderation, batch post updates, and unknown routes never trigger full rebuild
    const nonFullCases: Array<{
      pathname: string;
      cacheScopeHeader: string | null;
      expectQueued: boolean;
    }> = [
      { pathname: "/api/v1/admin/comments/5", cacheScopeHeader: "comment:10", expectQueued: true },
      {
        pathname: "/api/v1/admin/comments/batch",
        cacheScopeHeader: "comment:1,2",
        expectQueued: true,
      },
      {
        pathname: "/api/v1/admin/entries/batch",
        cacheScopeHeader: "entry:1,2",
        expectQueued: true,
      },
      {
        pathname: "/api/v1/admin/resources/other/items",
        cacheScopeHeader: null,
        expectQueued: false,
      },
      { pathname: "/api/v1/plugins/demo-mode/media", cacheScopeHeader: null, expectQueued: false },
    ];
    for (const tc of nonFullCases) {
      const { env, stored, queued } = createMockEnv();
      const res = await handleMirrorAfterApiMutation({
        request: new Request(`https://blog.example${tc.pathname}`, { method: "POST" }),
        env,
        pathname: tc.pathname,
        method: "POST",
        origin: "https://blog.example",
        cacheScopeHeader: tc.cacheScopeHeader,
        parsedBody: null,
        response: new Response(JSON.stringify({ ok: true }), { status: 200 }),
      });
      expect(res.headers.get("X-Rin-Mirror-Rebuild-Required")).toBeNull();
      expect(stored.has(MIRROR_DIRTY_KEY)).toBe(false);
      expect(queued.length).toBe(tc.expectQueued ? 1 : 0);
    }

    // 2b. Editing/batch-updating legacy type="page" entries emits incremental "entry" (not "full")
    expect(
      classifyMirrorMutation("/api/v1/admin/entries/12", "PUT", {
        id: 12,
        type: "page",
        previousType: "page",
      }),
    ).toEqual({ scope: "entry", entryId: 12 });
    {
      const { env, stored, queued } = createMockEnv();
      const res = await handleMirrorAfterApiMutation({
        request: new Request("https://blog.example/api/v1/admin/entries/12", { method: "PUT" }),
        env,
        pathname: "/api/v1/admin/entries/12",
        method: "PUT",
        origin: "https://blog.example",
        cacheScopeHeader: "entry:12",
        parsedBody: { id: 12, type: "page", previousType: "page" },
        response: new Response(JSON.stringify({ id: 12, type: "page" }), { status: 200 }),
      });
      expect(res.headers.get("X-Rin-Mirror-Rebuild-Required")).toBeNull();
      expect(stored.has(MIRROR_DIRTY_KEY)).toBe(false);
      expect(queued).toHaveLength(1);
    }

    // 3. Genuine site-wide routes (including settings with navigation) mark dirty and set X-Rin-Mirror-Rebuild-Required: 1
    for (const tc of [
      { pathname: "/api/v1/admin/theme", body: null },
      { pathname: "/api/v1/admin/modules", body: null },
      {
        pathname: "/api/v1/admin/settings",
        body: { navigation: [{ id: "about", kind: "custom", href: "/about", visible: true }] },
      },
    ]) {
      const { env, stored, queued } = createMockEnv();
      const res = await handleMirrorAfterApiMutation({
        request: new Request(`https://blog.example${tc.pathname}`, { method: "PATCH" }),
        env,
        pathname: tc.pathname,
        method: "PATCH",
        origin: "https://blog.example",
        cacheScopeHeader: null,
        parsedBody: tc.body,
        response: new Response(JSON.stringify({ ok: true }), { status: 200 }),
      });
      expect(res.headers.get("X-Rin-Mirror-Rebuild-Required")).toBe("1");
      expect(stored.has(MIRROR_DIRTY_KEY)).toBe(true);
      expect(queued).toHaveLength(0);
    }
  });

  test("triggerMirrorSync rerenders stale entries in batches before syncing mirror when staleEntryCount > 0", async () => {
    const calls: string[] = [];
    const toastSuccess = spyOn(toast, "success").mockImplementation(() => "" as never);
    let rerenderBatch = 0;
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      calls.push(url);
      if (url.includes("/api/v1/admin/entries/stale-renders/rerender")) {
        rerenderBatch += 1;
        return new Response(
          JSON.stringify(
            rerenderBatch === 1
              ? { processed: 10, failed: 0, remaining: 3, currentRenderVersion: 5 }
              : { processed: 3, failed: 0, remaining: 0, currentRenderVersion: 5 },
          ),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/v1/admin/mirror/sync")) {
        return new Response(
          JSON.stringify({
            ok: true,
            scope: "full",
            written: 13,
            deleted: 0,
            purged: 0,
            durationMs: 40,
            background: false,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          bound: true,
          bindingName: "SITE_BUCKET",
          initialized: true,
          pageCount: 13,
          epoch: 2,
          siteOrigin: "https://blog.example",
          job: null,
          needsRebuild: false,
          dirtyUpdatedAt: null,
          staleEntryCount: 0,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch);
    spies.push(toastSuccess, fetchSpy);

    setInitialMirrorStatus({
      bound: true,
      bindingName: "SITE_BUCKET",
      initialized: true,
      pageCount: 10,
      epoch: 1,
      siteOrigin: "https://blog.example",
      job: null,
      needsRebuild: false,
      staleEntryCount: 13,
    });
    expect(useMirrorSync().hasStaleEntries.value).toBe(true);

    await triggerMirrorSync();
    expect(calls).toEqual([
      "/api/v1/admin/entries/stale-renders/rerender",
      "/api/v1/admin/entries/stale-renders/rerender",
      "/api/v1/admin/mirror/sync?background=1",
      "/api/v1/admin/mirror/status",
    ]);
    expect(useMirrorSync().rerenderPhase.value.active).toBe(false);
    expect(useMirrorSync().hasStaleEntries.value).toBe(false);
    expect(toastSuccess).toHaveBeenCalledTimes(1);
  });

  test("triggerMirrorSync aborts before mirror sync when rerender reports failures or throws", async () => {
    const calls: string[] = [];
    const toastError = spyOn(toast, "error").mockImplementation(() => "" as never);
    let shouldThrow = false;
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      calls.push(url);
      if (url.includes("/api/v1/admin/entries/stale-renders/rerender")) {
        if (shouldThrow) {
          return new Response(JSON.stringify({ message: "boom" }), {
            status: 500,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response(
          JSON.stringify({ processed: 2, failed: 1, remaining: 1, currentRenderVersion: 5 }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          bound: true,
          bindingName: "SITE_BUCKET",
          initialized: true,
          pageCount: 10,
          epoch: 1,
          siteOrigin: "https://blog.example",
          job: null,
          needsRebuild: false,
          staleEntryCount: 1,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch);
    spies.push(toastError, fetchSpy);

    setInitialMirrorStatus({
      bound: true,
      bindingName: "SITE_BUCKET",
      initialized: true,
      pageCount: 10,
      epoch: 1,
      siteOrigin: "https://blog.example",
      job: null,
      needsRebuild: false,
      staleEntryCount: 3,
    });

    await triggerMirrorSync();
    expect(calls.some((u) => u.includes("/api/v1/admin/mirror/sync"))).toBe(false);
    expect(useMirrorSync().rerenderPhase.value.active).toBe(false);
    expect(toastError).toHaveBeenCalledTimes(1);

    calls.length = 0;
    shouldThrow = true;
    await triggerMirrorSync();
    expect(calls.some((u) => u.includes("/api/v1/admin/mirror/sync"))).toBe(false);
    expect(useMirrorSync().rerenderPhase.value.active).toBe(false);
    expect(toastError).toHaveBeenCalledTimes(2);
  });

  test("triggerMirrorSync skips rerender endpoint when staleEntryCount is 0", async () => {
    const calls: string[] = [];
    const toastSuccess = spyOn(toast, "success").mockImplementation(() => "" as never);
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      calls.push(url);
      if (url.includes("/api/v1/admin/mirror/sync")) {
        return new Response(
          JSON.stringify({
            ok: true,
            scope: "full",
            written: 4,
            deleted: 0,
            purged: 0,
            durationMs: 12,
            background: false,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          bound: true,
          bindingName: "SITE_BUCKET",
          initialized: true,
          pageCount: 4,
          epoch: 2,
          siteOrigin: "https://blog.example",
          job: null,
          needsRebuild: false,
          staleEntryCount: 0,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch);
    spies.push(toastSuccess, fetchSpy);

    setInitialMirrorStatus({
      bound: true,
      bindingName: "SITE_BUCKET",
      initialized: true,
      pageCount: 4,
      epoch: 1,
      siteOrigin: "https://blog.example",
      job: null,
      needsRebuild: true,
      staleEntryCount: 0,
    });
    expect(useMirrorSync().hasStaleEntries.value).toBe(false);

    await triggerMirrorSync();
    expect(calls.some((u) => u.includes("/stale-renders/rerender"))).toBe(false);
    expect(calls).toEqual([
      "/api/v1/admin/mirror/sync?background=1",
      "/api/v1/admin/mirror/status",
    ]);
  });
});
