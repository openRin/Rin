import { afterEach, describe, expect, spyOn, test } from "bun:test";
import type { TranslateFn } from "@openrin/i18n";
import { apiClient } from "../api-client.ts";
import {
  applyPendingMigrations,
  checkPendingMigrations,
  migrationState,
  refreshSystemNotices,
  resetSystemNoticesForTest,
} from "../system-notices.ts";
import { useMirrorSync } from "../use-mirror-sync.ts";

const spies: Array<{ mockRestore: () => void }> = [];

afterEach(() => {
  for (const spy of spies.splice(0)) {
    spy.mockRestore();
  }
  resetSystemNoticesForTest();
});

const stubT = ((key: string) => key) as unknown as TranslateFn;

describe("system-notices", () => {
  test("checkPendingMigrations deduplicates concurrent calls and caches checked state", async () => {
    let calls = 0;
    spies.push(
      spyOn(apiClient, "getMigrationStatus").mockImplementation(async () => {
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
      spyOn(apiClient, "applyMigrations").mockResolvedValue({
        applied: ["0004_extra.sql"],
        alreadyApplied: ["0000_init.sql"],
        pending: [],
      }),
      spyOn(apiClient, "getAdminSettings").mockImplementation(async () => {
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
    let staleCalls = 0;

    spies.push(
      spyOn(apiClient, "listStaleRenders").mockImplementation(async () => {
        staleCalls += 1;
        return {
          currentRenderVersion: 2,
          items: [],
          outdatedCount: 0,
          fallbackCount: 0,
          minCachedVersion: null,
        };
      }),
      spyOn(apiClient, "getMigrationStatus").mockImplementation(async () => {
        migCalls += 1;
        return { applied: [], pending: ["0004_extra.sql"], total: 1 };
      }),
      spyOn(apiClient, "getMirrorStatus").mockImplementation(async () => {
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

    await refreshSystemNotices(false, true);
    expect(staleCalls).toBe(1);
    expect(migCalls).toBe(0);
    expect(mirrorCalls).toBe(0);

    await refreshSystemNotices(true, true);
    expect(staleCalls).toBe(2);
    expect(migCalls).toBe(1);
    expect(mirrorCalls).toBe(1);
    expect(migrationState.pending).toEqual(["0004_extra.sql"]);
    expect(useMirrorSync().mirrorStatus.value?.initialized).toBe(false);
  });
});
