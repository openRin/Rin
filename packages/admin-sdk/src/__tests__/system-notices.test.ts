import { afterEach, describe, expect, spyOn, test } from "bun:test";
import type { TranslateFn } from "@openrin/i18n";
import { toast } from "@openrin/ui";
import { getAdminPluginHost } from "../lib/admin-kernel.ts";
import { coreApi } from "../lib/core-api.ts";
import { apiRequestWithMeta, registerMirrorRebuildHandler } from "../lib/http.ts";
import {
  applyPendingMigrations,
  checkPendingMigrations,
  migrationState,
  refreshSystemNotices,
  resetSystemNoticesForTest,
} from "../lib/system-notices.ts";
import {
  markMirrorNeedsRebuild,
  resetMirrorSyncForTest,
  setInitialMirrorStatus,
  useMirrorSync,
} from "../lib/use-mirror-sync.ts";

const spies: Array<{ mockRestore: () => void }> = [];

afterEach(() => {
  for (const spy of spies.splice(0)) {
    spy.mockRestore();
  }
  resetMirrorSyncForTest();
  resetSystemNoticesForTest();
});

const stubT = ((key: string) => key) as unknown as TranslateFn;

describe("system-notices", () => {
  test("checkPendingMigrations deduplicates concurrent calls and caches checked state", async () => {
    let calls = 0;
    spies.push(
      spyOn(coreApi, "getMigrationStatus").mockImplementation(async () => {
        calls += 1;
        return { applied: ["0000_init.sql"], pending: ["0004_extra.sql"], total: 2 };
      }),
    );

    await Promise.all([checkPendingMigrations(), checkPendingMigrations()]);
    expect(calls).toBe(1);
    expect(migrationState.checked).toBe(true);
    expect(migrationState.pending).toEqual(["0004_extra.sql"]);

    await checkPendingMigrations();
    expect(calls).toBe(1);

    await checkPendingMigrations(true);
    expect(calls).toBe(2);
  });

  test("applyPendingMigrations clears pending list and refreshes settings", async () => {
    migrationState.pending = ["0004_extra.sql"];
    let refreshedSettings = false;

    spies.push(
      spyOn(coreApi, "applyMigrations").mockResolvedValue({
        applied: ["0004_extra.sql"],
        alreadyApplied: ["0000_init.sql"],
        pending: [],
      }),
      spyOn(coreApi, "getAdminSettings").mockImplementation(async () => {
        refreshedSettings = true;
        return null as never;
      }),
    );

    const ok = await applyPendingMigrations(stubT);
    expect(ok).toBe(true);
    expect(migrationState.pending).toEqual([]);
    expect(migrationState.applying).toBe(false);
    expect(refreshedSettings).toBe(true);
  });

  test("refreshSystemNotices skips admin-only checks for non-admins and runs them for admins", async () => {
    let migCalls = 0;
    let mirrorCalls = 0;

    spies.push(
      spyOn(coreApi, "getMigrationStatus").mockImplementation(async () => {
        migCalls += 1;
        return { applied: [], pending: ["0004_extra.sql"], total: 1 };
      }),
      spyOn(coreApi, "getMirrorStatus").mockImplementation(async () => {
        mirrorCalls += 1;
        return {
          bound: true,
          bindingName: "SITE_BUCKET",
          initialized: false,
          pageCount: 0,
          epoch: 1,
          siteOrigin: "https://blog.example",
          job: null,
        };
      }),
    );

    const received: Array<{ isAdmin: boolean; force: boolean }> = [];
    const dispose = getAdminPluginHost().kernel.events.on("admin:refresh-notices", (payload) => {
      received.push(payload);
    });
    try {
      await refreshSystemNotices(false, true);
      expect(migCalls).toBe(0);
      expect(mirrorCalls).toBe(0);

      await refreshSystemNotices(true, true);
      expect(migCalls).toBe(1);
      expect(mirrorCalls).toBe(1);
      expect(received).toEqual([
        { isAdmin: false, force: true },
        { isAdmin: true, force: true },
      ]);
      expect(migrationState.pending).toEqual(["0004_extra.sql"]);
      expect(useMirrorSync().mirrorStatus.value?.initialized).toBe(false);
    } finally {
      dispose();
    }
  });

  test("markMirrorNeedsRebuild sets needsRebuild once and deduplicates repeated toasts", () => {
    const toastSpy = spyOn(toast, "info").mockImplementation(() => "" as never);
    spies.push(toastSpy);

    // Uninitialized mirror does not set needsRebuild or emit toast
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

    // Initialized mirror sets needsRebuild and emits toast only on false -> true transition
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

  test("apiRequestWithMeta invokes registered rebuild handler when X-Rin-Mirror-Rebuild-Required is 1", async () => {
    let triggered = 0;
    registerMirrorRebuildHandler(() => {
      triggered += 1;
    });
    const fetchSpy = spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "X-Rin-Mirror-Rebuild-Required": "1",
        },
      }),
    );
    spies.push(fetchSpy);
    try {
      const res = await apiRequestWithMeta<{ ok: boolean }>("/api/v1/admin/settings", {
        method: "PATCH",
      });
      expect(res.data).toEqual({ ok: true });
      expect(triggered).toBe(1);
    } finally {
      registerMirrorRebuildHandler(markMirrorNeedsRebuild);
    }
  });
});
