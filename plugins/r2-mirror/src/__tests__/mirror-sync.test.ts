import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { getAdminPluginHost, refreshSystemNotices, taskSummaryState } from "@openrin/admin-runtime";
import type { RinEnv } from "@openrin/server";
import { toast } from "@openrin/ui";
import {
  loadMirrorStatus,
  setInitialMirrorStatus,
  triggerMirrorSync,
  useMirrorSync,
} from "../admin/use-mirror-sync.ts";
import { prepareMirrorPlan } from "../mirror/plan.ts";
import { MANIFEST_KEY, MIRROR_DIRTY_KEY } from "../mirror/types.ts";
import { handleMirrorAfterApiMutation } from "../server/mirror-hooks.ts";
import { processMirrorSyncMessages } from "../server/mirror-queue.ts";

const spies: Array<{ mockRestore: () => void }> = [];

afterEach(() => {
  for (const spy of spies.splice(0)) {
    spy.mockRestore();
  }
  setInitialMirrorStatus(null);
  taskSummaryState.activeJobs = [];
});

describe("r2-mirror sync", () => {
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

    try {
      await refreshSystemNotices(false, true);
      expect(mirrorCalls).toBe(0);

      await refreshSystemNotices(true, true);
      expect(mirrorCalls).toBe(1);
      expect(useMirrorSync().mirrorStatus.value?.initialized).toBe(false);
    } finally {
      disposeNotice();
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
      if (url.includes("/api/v1/admin/tasks/summary")) {
        return new Response(
          JSON.stringify({ activeJobs: [], recentFailures: [], cacheNotices: [] }),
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

  test("provenance-driven after-mutation hook skips empty changes, dispatches affected paths, and marks dirty on structural changes", async () => {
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
        SITE_BUCKET: bucket,
        TASK_QUEUE: queue,
      } as unknown as RinEnv;
      return { env, stored, queued };
    };

    // 1. Empty provenance mutations are safe no-ops
    for (const pathname of [
      "/api/v1/admin/comments/batch",
      "/api/v1/admin/entries/batch",
      "/api/v1/plugins/demo-mode/media",
    ]) {
      const { env, stored, queued } = createMockEnv();
      const res = await handleMirrorAfterApiMutation({
        request: new Request(`https://blog.example${pathname}`, { method: "POST" }),
        env,
        pathname,
        method: "POST",
        origin: "https://blog.example",
        mutatedTags: [],
        affectedPaths: [],
        overflow: false,
        structuralTables: [],
        parsedBody: null,
        response: new Response(JSON.stringify({ ok: true }), { status: 200 }),
      });
      expect(res.headers.get("X-Rin-Task-Queued")).toBeNull();
      expect(stored.has(MIRROR_DIRTY_KEY)).toBe(false);
      expect(queued).toHaveLength(0);
    }

    // 2. Scoped affectedPaths enqueue deps sync without marking dirty
    {
      const { env, stored, queued } = createMockEnv();
      const res = await handleMirrorAfterApiMutation({
        request: new Request("https://blog.example/api/v1/admin/entries/12", { method: "PUT" }),
        env,
        pathname: "/api/v1/admin/entries/12",
        method: "PUT",
        origin: "https://blog.example",
        mutatedTags: ["entry:12"],
        affectedPaths: ["/post/hello", "/en/post/hello"],
        overflow: false,
        structuralTables: [],
        parsedBody: null,
        response: new Response(JSON.stringify({ id: 12 }), { status: 200 }),
      });
      expect(res.headers.get("X-Rin-Task-Queued")).toBe("1");
      expect(stored.has(MIRROR_DIRTY_KEY)).toBe(false);
      expect(queued).toHaveLength(1);
      expect(queued[0]).toMatchObject({
        type: "mirror:sync",
        data: { scope: "deps", paths: ["/post/hello", "/en/post/hello"] },
      });
    }

    // 3. Structural table mutations or overflow mark dirty and debounce full sync
    for (const tc of [
      { pathname: "/api/v1/admin/theme", overflow: false, structuralTables: ["entries"] },
      { pathname: "/api/v1/admin/settings", overflow: true, structuralTables: [] },
    ]) {
      const { env, stored, queued } = createMockEnv();
      const res = await handleMirrorAfterApiMutation({
        request: new Request(`https://blog.example${tc.pathname}`, { method: "PATCH" }),
        env,
        pathname: tc.pathname,
        method: "PATCH",
        origin: "https://blog.example",
        mutatedTags: ["site:siteName"],
        affectedPaths: [],
        overflow: tc.overflow,
        structuralTables: tc.structuralTables,
        parsedBody: null,
        response: new Response(JSON.stringify({ ok: true }), { status: 200 }),
      });
      expect(res.headers.get("X-Rin-Task-Queued")).toBe("1");
      expect(stored.has(MIRROR_DIRTY_KEY)).toBe(true);
      expect(queued).toHaveLength(1);
    }

    // 4. Empty queue deps messages ack cleanly without dispatching
    {
      const { env, queued } = createMockEnv();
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
                scope: "deps",
                paths: [],
              },
            },
            ack() {
              acked += 1;
            },
            retry() {
              throw new Error("should not retry empty deps scope");
            },
          } as unknown as Message<unknown>,
        ],
        env,
      );
      expect(acked).toBe(1);
      expect(queued).toHaveLength(0);
    }

    // 5. prepareMirrorPlan handles comment scope with valid entryId and skips empty scopes
    {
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
      const { env, stored } = createMockEnv();
      env.DB = db;
      stored.set(
        MANIFEST_KEY,
        JSON.stringify({
          epoch: 1,
          keys: ["index.html", "post/hello/index.html"],
          entryKeys: { "1": ["post/hello/index.html"] },
        }),
      );
      expect(await prepareMirrorPlan(env, { scope: "comment" })).toBeNull();
      expect(await prepareMirrorPlan(env, { scope: "comment", entryIds: [] })).toBeNull();
      expect(await prepareMirrorPlan(env, { scope: "entry" })).toBeNull();
      expect(await prepareMirrorPlan(env, { scope: "plugin" })).toBeNull();
      const validCommentPlan = await prepareMirrorPlan(env, { scope: "comment", entryId: 1 });
      expect(validCommentPlan?.scope).toBe("comment");
      expect(validCommentPlan?.pathsToWrite).toEqual(["/post/hello"]);
    }
  });

  test("triggerMirrorSync queues background stale-renders job when staleEntryCount > 0", async () => {
    const calls: string[] = [];
    const toastInfo = spyOn(toast, "info").mockImplementation(() => "" as never);
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      calls.push(url);
      if (url.includes("/api/v1/admin/entries/stale-renders/rerender?background=1")) {
        return new Response(
          JSON.stringify({
            queued: true,
            jobId: "job-rerender-1",
            total: 13,
            processed: 0,
            failed: 0,
            remaining: 13,
            currentRenderVersion: 5,
          }),
          { status: 202, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/v1/admin/tasks/summary")) {
        return new Response(
          JSON.stringify({ activeJobs: [], recentFailures: [], cacheNotices: [] }),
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
    spies.push(toastInfo, fetchSpy);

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
    expect(
      calls.some((u) => u.includes("/api/v1/admin/entries/stale-renders/rerender?background=1")),
    ).toBe(true);
    expect(calls.some((u) => u.includes("/api/v1/admin/mirror/sync"))).toBe(false);
    expect(toastInfo).toHaveBeenCalledTimes(1);
  });

  test("triggerMirrorSync aborts before mirror sync when sync fallback rerender reports failures or throws", async () => {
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
          JSON.stringify({
            queued: false,
            processed: 2,
            failed: 1,
            remaining: 1,
            currentRenderVersion: 5,
          }),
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
    expect(toastError).toHaveBeenCalledTimes(1);

    calls.length = 0;
    shouldThrow = true;
    await triggerMirrorSync();
    expect(calls.some((u) => u.includes("/api/v1/admin/mirror/sync"))).toBe(false);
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
      if (url.includes("/api/v1/admin/tasks/summary")) {
        return new Response(
          JSON.stringify({ activeJobs: [], recentFailures: [], cacheNotices: [] }),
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
    expect(calls.slice(0, 2)).toEqual([
      "/api/v1/admin/mirror/sync?background=1",
      "/api/v1/admin/mirror/status",
    ]);
  });

  test("derives live progress from taskSummaryState.activeJobs and refreshes status once on completion", async () => {
    let statusCalls = 0;
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async () => {
      statusCalls += 1;
      return new Response(
        JSON.stringify({
          bound: true,
          bindingName: "SITE_BUCKET",
          initialized: true,
          pageCount: 12,
          epoch: 3,
          siteOrigin: "https://blog.example",
          job: null,
          needsRebuild: false,
          staleEntryCount: 0,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch);
    spies.push(fetchSpy);

    const mirror = useMirrorSync();
    setInitialMirrorStatus({
      bound: true,
      bindingName: "SITE_BUCKET",
      initialized: true,
      pageCount: 10,
      epoch: 2,
      siteOrigin: "https://blog.example",
      job: null,
      needsRebuild: true,
      staleEntryCount: 0,
    });

    taskSummaryState.activeJobs = [
      {
        id: "mirror-job-1",
        type: "mirror:sync",
        pluginId: "r2-mirror",
        title: "adminSettings.mirrorTaskFull",
        status: "running",
        phase: "render",
        permission: "site:manage",
        createdBy: 1,
        dedupeKey: "mirror:full",
        generation: 1,
        total: 10,
        completed: 4,
        skipped: 0,
        failed: 0,
        retryable: true,
        meta: {},
        errors: [],
        lastError: null,
        cacheScope: null,
        runAfter: null,
        startedAt: "2026-01-01T00:00:00.000Z",
        finishedAt: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:01.000Z",
      },
    ];
    await Promise.resolve();
    expect(mirror.syncingMirror.value).toBe(true);
    expect(mirror.mirrorJob.value?.completed).toBe(4);
    expect(mirror.mirrorProgressPercent.value).toBe(40);
    expect(statusCalls).toBe(0);

    taskSummaryState.activeJobs = [];
    await new Promise((r) => setTimeout(r, 10));
    expect(statusCalls).toBe(1);
    expect(mirror.mirrorStatus.value?.pageCount).toBe(12);
    expect(mirror.syncingMirror.value).toBe(false);
  });
});
