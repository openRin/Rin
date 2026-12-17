import type { TranslateFn } from "@openrin/i18n";
import { toast } from "@openrin/ui";
import { reactive } from "vue";
import { getAdminPluginHost } from "./admin-kernel.ts";
import { coreApi } from "./core-api.ts";
import { toastApiError } from "./ui-utils.ts";
import { loadMirrorStatus, resetMirrorSyncForTest } from "./use-mirror-sync.ts";

export const migrationState = reactive({
  checked: false,
  pending: [] as string[],
  applying: false,
});

let inflightMigrationCheck: Promise<void> | null = null;

export async function checkPendingMigrations(force = false): Promise<void> {
  if (migrationState.checked && !force) return;
  if (inflightMigrationCheck && !force) {
    await inflightMigrationCheck;
    return;
  }

  inflightMigrationCheck = (async () => {
    try {
      const res = await coreApi.getMigrationStatus();
      migrationState.pending = res.pending;
      migrationState.checked = true;
    } catch {
      // Ignore background check failures when unauthenticated or offline
    } finally {
      inflightMigrationCheck = null;
    }
  })();

  await inflightMigrationCheck;
}

export async function applyPendingMigrations(
  t: TranslateFn,
  onApplied?: () => Promise<void> | void,
): Promise<boolean> {
  if (migrationState.applying) return false;
  migrationState.applying = true;
  try {
    const res = await coreApi.applyMigrations();
    migrationState.pending = res.pending;
    migrationState.checked = true;
    toast.success(t("adminSettings.migrationsApplied", { count: res.applied.length }));
    await coreApi.getAdminSettings(true).catch(() => null);
    await onApplied?.();
    return true;
  } catch (err) {
    toastApiError(err, t("adminSettings.migrationsApplyFailed"));
    return false;
  } finally {
    migrationState.applying = false;
  }
}

export async function refreshSystemNotices(isAdmin: boolean, force = false): Promise<void> {
  const tasks: Promise<unknown>[] = [
    getAdminPluginHost().kernel.events.parallel("admin:refresh-notices", { isAdmin, force }),
  ];
  if (isAdmin) {
    tasks.push(checkPendingMigrations(force), loadMirrorStatus(force));
  }
  await Promise.all(tasks);
}

export function resetSystemNoticesForTest(): void {
  migrationState.checked = false;
  migrationState.pending = [];
  migrationState.applying = false;
  inflightMigrationCheck = null;
  resetMirrorSyncForTest();
}
