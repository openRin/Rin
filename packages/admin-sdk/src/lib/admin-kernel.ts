import type { FeatureId, SupportedLocale } from "@openrin/contracts";
import {
  createKernel,
  type Disposer,
  type Kernel,
  PluginReconciler,
  type ReconcilePluginEntry,
} from "@openrin/plugin-kernel";
import type {
  AdminNavItemDefinition,
  AdminPluginDefinition,
  AdminRegistryService,
  AdminRouteDefinition,
  AdminSlotDefinition,
  AdminSlotName,
} from "@openrin/plugin-kernel/admin";
import { type Component, computed, type Ref, ref } from "vue";
import type { RouteRecordRaw, Router } from "vue-router";
import { getAdminLocale } from "./i18n.ts";

export interface AdminMediaService {
  ImagePickerDialog: Component;
}

declare module "@openrin/plugin-kernel/types" {
  interface Services {
    media: AdminMediaService;
  }
}

export interface RegisteredAdminNavItem extends AdminNavItemDefinition {
  readonly order: number;
}

export interface RegisteredAdminSlotItem extends AdminSlotDefinition {
  readonly order: number;
}

let boundRouter: Router | null = null;

export function createAdminPluginHost(entries: readonly ReconcilePluginEntry[] = []) {
  const navMap = new Map<string, RegisteredAdminNavItem>();
  const slotsMap = new Map<string, Map<string, RegisteredAdminSlotItem>>();
  const messagesMap = new Map<string, Map<string, Record<string, string>>>();
  const registeredRoutes = new Map<string, RouteRecordRaw>();
  const registeredRootRoutes = new Map<string, RouteRecordRaw>();

  const navVersion = ref(0);
  const slotsVersion = ref(0);
  const messagesVersion = ref(0);
  const pendingFlushes = new Set<Ref<number>>();
  let batchDepth = 0;
  let msgIdSeq = 0;
  let routerRef: Router | null = boundRouter;

  const touch = (version: Ref<number>): void => {
    if (batchDepth > 0) {
      pendingFlushes.add(version);
    } else {
      version.value += 1;
    }
  };

  const flushPending = (): void => {
    for (const version of pendingFlushes) {
      version.value += 1;
    }
    pendingFlushes.clear();
  };

  const kernel: Kernel = createKernel();
  const reconciler = new PluginReconciler(kernel);
  reconciler.registerAll(entries);

  const registry: AdminRegistryService = {
    locale: {
      get value(): string {
        return getAdminLocale();
      },
    },
    addNavItem(item: AdminNavItemDefinition): Disposer {
      const record: RegisteredAdminNavItem = {
        ...item,
        order: item.order ?? 100,
      };
      navMap.set(record.id, record);
      touch(navVersion);
      return () => {
        if (navMap.get(record.id) === record) {
          navMap.delete(record.id);
          touch(navVersion);
        }
      };
    },
    addRoute(route: AdminRouteDefinition): Disposer {
      const routeName = route.name;
      const childPath = route.path.replace(/^\/+/, "");
      const rawRoute = {
        path: childPath,
        name: routeName,
        component: route.component,
        meta: { ...(route.meta ?? {}) },
      } as RouteRecordRaw;
      registeredRoutes.set(routeName, rawRoute);
      const targetRouter = routerRef ?? boundRouter;
      if (targetRouter && !targetRouter.hasRoute(routeName)) {
        targetRouter.addRoute("admin-shell", rawRoute);
      }

      return () => {
        registeredRoutes.delete(routeName);
        const activeRouter = routerRef ?? boundRouter;
        if (activeRouter?.hasRoute(routeName)) {
          activeRouter.removeRoute(routeName);
        }
      };
    },
    addRootRoute(route: AdminRouteDefinition): Disposer {
      const routeName = route.name;
      const rootPath = route.path.startsWith("/") ? route.path : `/${route.path}`;
      const rawRoute = {
        path: rootPath,
        name: routeName,
        component: route.component,
        meta: { ...(route.meta ?? {}) },
      } as RouteRecordRaw;
      registeredRootRoutes.set(routeName, rawRoute);
      const targetRouter = routerRef ?? boundRouter;
      if (targetRouter && !targetRouter.hasRoute(routeName)) {
        targetRouter.addRoute(rawRoute);
      }

      return () => {
        registeredRootRoutes.delete(routeName);
        const activeRouter = routerRef ?? boundRouter;
        if (activeRouter?.hasRoute(routeName)) {
          activeRouter.removeRoute(routeName);
        }
      };
    },
    addSlot(slot: AdminSlotName, definition: AdminSlotDefinition): Disposer {
      const record: RegisteredAdminSlotItem = {
        ...definition,
        order: definition.order ?? 100,
      };
      let slotBucket = slotsMap.get(slot);
      if (!slotBucket) {
        slotBucket = new Map();
        slotsMap.set(slot, slotBucket);
      }
      slotBucket.set(record.id, record);
      touch(slotsVersion);

      return () => {
        const cur = slotsMap.get(slot);
        if (cur?.get(record.id) === record) {
          cur.delete(record.id);
          if (cur.size === 0) slotsMap.delete(slot);
          touch(slotsVersion);
        }
      };
    },
    addMessages(locale: string, messages: Record<string, unknown>): Disposer {
      const bucketId = `msg_${++msgIdSeq}`;
      const stringMessages: Record<string, string> = {};
      const flatten = (obj: Record<string, unknown>, prefix: string) => {
        for (const [k, v] of Object.entries(obj)) {
          const fullKey = prefix ? `${prefix}.${k}` : k;
          if (typeof v === "string") {
            stringMessages[fullKey] = v;
          } else if (v && typeof v === "object" && !Array.isArray(v)) {
            flatten(v as Record<string, unknown>, fullKey);
          }
        }
      };
      flatten(messages, "");
      let byLocale = messagesMap.get(locale);
      if (!byLocale) {
        byLocale = new Map();
        messagesMap.set(locale, byLocale);
      }
      byLocale.set(bucketId, stringMessages);
      touch(messagesVersion);

      return () => {
        const cur = messagesMap.get(locale);
        if (!cur?.delete(bucketId)) return;
        if (cur.size === 0) messagesMap.delete(locale);
        touch(messagesVersion);
      };
    },
  };

  kernel.provide("admin", registry);

  async function reconcile(states: Record<string, boolean>): Promise<void> {
    const nextStates = { ...states };
    batchDepth += 1;
    try {
      await reconciler.reconcile(nextStates);
    } finally {
      batchDepth -= 1;
      if (batchDepth === 0) {
        flushPending();
      }
    }

    if (batchDepth === 0) {
      const targetRouter = routerRef ?? boundRouter;
      const current = targetRouter?.currentRoute.value;
      const featureId = (current?.meta?.featureId ?? current?.params?.pluginId) as
        | FeatureId
        | undefined;
      if (targetRouter && featureId && nextStates[featureId] === false) {
        await targetRouter.replace("/");
      }
    }
  }

  return {
    kernel,
    reconciler,
    reconcile,
    attachRouter(router: Router) {
      routerRef = router;
      for (const [routeName, rawRoute] of registeredRoutes) {
        if (!router.hasRoute(routeName)) {
          router.addRoute("admin-shell", rawRoute);
        }
      }
      for (const [routeName, rawRoute] of registeredRootRoutes) {
        if (!router.hasRoute(routeName)) {
          router.addRoute(rawRoute);
        }
      }
    },
    navItems: computed(() => {
      void navVersion.value;
      return [...navMap.values()].sort((a, b) => a.order - b.order);
    }),
    getSlotItems(slot: AdminSlotName): RegisteredAdminSlotItem[] {
      void slotsVersion.value;
      const bucket = slotsMap.get(slot);
      return bucket ? [...bucket.values()].sort((a, b) => a.order - b.order) : [];
    },
    lookupMessage(locale: SupportedLocale, key: string): string | undefined {
      void messagesVersion.value;
      const byLocale = messagesMap.get(locale);
      if (byLocale) {
        for (const dict of byLocale.values()) {
          if (key in dict) return dict[key];
        }
      }
      if (locale !== "en") {
        const enDicts = messagesMap.get("en");
        if (enDicts) {
          for (const dict of enDicts.values()) {
            if (key in dict) return dict[key];
          }
        }
      }
      return undefined;
    },
  };
}

let hostInstance: ReturnType<typeof createAdminPluginHost> | null = null;

export function initAdminPluginHost(entries: readonly ReconcilePluginEntry[]) {
  hostInstance = createAdminPluginHost(entries);
  if (boundRouter) {
    hostInstance.attachRouter(boundRouter);
  }
  return hostInstance;
}

export function getAdminPluginHost() {
  if (!hostInstance) {
    hostInstance = createAdminPluginHost();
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
export type { AdminPluginDefinition };
