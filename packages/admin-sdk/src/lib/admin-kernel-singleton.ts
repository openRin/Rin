import type { SupportedLocale } from "@openrin/contracts";
import type { ReconcilePluginEntry } from "@openrin/plugin-kernel";
import type { AdminSlotName } from "@openrin/plugin-kernel/admin";
import { computed } from "vue";
import type { Router } from "vue-router";
import { createAdminPluginHost, type RegisteredAdminSlotItem } from "./admin-kernel.ts";

let boundRouter: Router | null = null;
let hostInstance: ReturnType<typeof createAdminPluginHost> | null = null;

export function initAdminPluginHost(entries: readonly ReconcilePluginEntry[]) {
  hostInstance = createAdminPluginHost(entries, boundRouter);
  if (boundRouter) {
    hostInstance.attachRouter(boundRouter);
  }
  return hostInstance;
}

export function getAdminPluginHost() {
  if (!hostInstance) {
    hostInstance = createAdminPluginHost([], boundRouter);
  }
  return hostInstance;
}

export function attachAdminRouter(router: Router): void {
  boundRouter = router;
  getAdminPluginHost().attachRouter(router);
}

export async function reconcileAdminPlugins(states: Record<string, boolean>): Promise<void> {
  await getAdminPluginHost().reconcile(states);
}

export const adminNavItems = computed(() => getAdminPluginHost().navItems.value);

export function getAdminSlotItems(slot: AdminSlotName): RegisteredAdminSlotItem[] {
  return getAdminPluginHost().getSlotItems(slot);
}

export const adminRootComponents = computed(() =>
  getAdminSlotItems("root:overlay").map((item) => ({ id: item.id, component: item.component })),
);

export function lookupAdminPluginMessage(locale: SupportedLocale, key: string): string | undefined {
  return getAdminPluginHost().lookupMessage(locale, key);
}
