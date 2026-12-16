import type { FeatureId, SupportedLocale } from "@openrin/contracts";
import type { ResourceUiManifest } from "@openrin/edge-core/resources";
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
import type { PluginConfigSchema } from "@openrin/plugin-kernel/schema";
import { type Component, computed, shallowRef } from "vue";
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

function shallowBoolMapEqual(
  a: Record<string, boolean> | null,
  b: Readonly<Record<string, boolean>>,
): boolean {
  if (!a) return false;
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (let i = 0; i < aKeys.length; i++) {
    const k = aKeys[i]!;
    if (a[k] !== b[k]) return false;
  }
  return true;
}

export function createAdminPluginHost(entries: readonly ReconcilePluginEntry[] = []) {
  const navItemsRef = shallowRef<RegisteredAdminNavItem[]>([]);
  const slotsRef = shallowRef<Map<string, RegisteredAdminSlotItem[]>>(new Map());
  const configSchemasRef = shallowRef<Map<string, PluginConfigSchema>>(new Map());
  const resourceManifestsRef = shallowRef<ResourceUiManifest[]>([]);
  const pluginStatesRef = shallowRef<Record<string, boolean>>({});
  const pluginMessagesRef = shallowRef<Map<string, Record<string, Record<string, string>>>>(
    new Map(),
  );
  const registeredRoutes = new Map<string, RouteRecordRaw>();
  let routerRef: Router | null = boundRouter;

  const navItemsBacking: RegisteredAdminNavItem[] = [];
  const slotsBacking = new Map<string, RegisteredAdminSlotItem[]>();
  const configSchemasBacking = new Map<string, PluginConfigSchema>();
  const pluginMessagesBacking = new Map<string, Record<string, Record<string, string>>>();
  let batchDepth = 0;
  let navDirty = false;
  let slotsDirty = false;
  let schemasDirty = false;
  let messagesDirty = false;
  let lastStatesSnapshot: Record<string, boolean> | null = null;

  const flushReactiveRefs = () => {
    if (navDirty) {
      navItemsRef.value = [...navItemsBacking].sort((a, b) => a.order - b.order);
      navDirty = false;
    }
    if (slotsDirty) {
      const next = new Map<string, RegisteredAdminSlotItem[]>();
      for (const [slot, list] of slotsBacking) {
        next.set(
          slot,
          [...list].sort((a, b) => a.order - b.order),
        );
      }
      slotsRef.value = next;
      slotsDirty = false;
    }
    if (schemasDirty) {
      configSchemasRef.value = new Map(configSchemasBacking);
      schemasDirty = false;
    }
    if (messagesDirty) {
      const next = new Map<string, Record<string, Record<string, string>>>();
      for (const [loc, dicts] of pluginMessagesBacking) {
        next.set(loc, { ...dicts });
      }
      pluginMessagesRef.value = next;
      messagesDirty = false;
    }
  };

  const kernel: Kernel = createKernel();
  const reconciler = new PluginReconciler(kernel);
  reconciler.registerAll(entries);

  let msgIdSeq = 0;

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
      const existingIdx = navItemsBacking.findIndex((x) => x.id === record.id);
      if (existingIdx !== -1) {
        navItemsBacking[existingIdx] = record;
      } else {
        navItemsBacking.push(record);
      }
      navDirty = true;
      if (batchDepth === 0) flushReactiveRefs();
      return () => {
        const idx = navItemsBacking.indexOf(record);
        if (idx !== -1) {
          navItemsBacking.splice(idx, 1);
          navDirty = true;
          if (batchDepth === 0) flushReactiveRefs();
        }
      };
    },
    addRoute(route: AdminRouteDefinition): Disposer {
      const routeName = route.name;
      const rawRoute = {
        path: route.path.replace(/^\/+/, ""),
        name: routeName,
        component: route.component,
        meta: {
          ...(route.meta ?? {}),
        },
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
    addSlot(slot: AdminSlotName, definition: AdminSlotDefinition): Disposer {
      const record: RegisteredAdminSlotItem = {
        ...definition,
        order: definition.order ?? 100,
      };
      const list = slotsBacking.get(slot) ?? [];
      const existingIdx = list.findIndex((x) => x.id === record.id);
      if (existingIdx !== -1) {
        list[existingIdx] = record;
      } else {
        list.push(record);
      }
      slotsBacking.set(slot, list);
      slotsDirty = true;
      if (batchDepth === 0) flushReactiveRefs();

      return () => {
        const cur = slotsBacking.get(slot);
        if (!cur) return;
        const idx = cur.indexOf(record);
        if (idx !== -1) {
          cur.splice(idx, 1);
          if (cur.length === 0) slotsBacking.delete(slot);
          slotsDirty = true;
          if (batchDepth === 0) flushReactiveRefs();
        }
      };
    },
    addMessages(locale: string, messages: Record<string, unknown>): Disposer {
      const bucketId = `msg_${++msgIdSeq}`;
      const stringMessages: Record<string, string> = {};
      for (const [k, v] of Object.entries(messages)) {
        if (typeof v === "string") {
          stringMessages[k] = v;
        }
      }
      const byLocale = pluginMessagesBacking.get(locale) ?? {};
      byLocale[bucketId] = stringMessages;
      pluginMessagesBacking.set(locale, byLocale);
      messagesDirty = true;
      if (batchDepth === 0) flushReactiveRefs();

      return () => {
        const cur = pluginMessagesBacking.get(locale);
        if (!cur || !(bucketId in cur)) return;
        delete cur[bucketId];
        messagesDirty = true;
        if (batchDepth === 0) flushReactiveRefs();
      };
    },
    registerConfigSchema(id: string, schema: PluginConfigSchema): Disposer {
      configSchemasBacking.set(id, schema);
      schemasDirty = true;
      if (batchDepth === 0) flushReactiveRefs();
      return () => {
        if (configSchemasBacking.delete(id)) {
          schemasDirty = true;
          if (batchDepth === 0) flushReactiveRefs();
        }
      };
    },
  };

  kernel.provide("admin", registry);

  async function reconcile(states: Record<string, boolean>): Promise<void> {
    if (shallowBoolMapEqual(lastStatesSnapshot, states)) {
      return;
    }
    const nextStates = { ...states };
    lastStatesSnapshot = nextStates;
    pluginStatesRef.value = nextStates;

    batchDepth++;
    try {
      await reconciler.reconcile(nextStates);
    } finally {
      batchDepth--;
      if (batchDepth === 0) {
        flushReactiveRefs();
      }
    }

    const targetRouter = routerRef ?? boundRouter;
    if (targetRouter) {
      const current = targetRouter.currentRoute.value;
      const featureId = (current.meta?.featureId ?? current.params?.pluginId) as
        | FeatureId
        | undefined;
      if (featureId && states[featureId] === false) {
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
    },
    navItems: computed(() => navItemsRef.value),
    resourceNavItems: computed(() =>
      resourceManifestsRef.value
        .filter((r) => pluginStatesRef.value[r.pluginId] !== false)
        .sort((a, b) => a.navOrder - b.navOrder),
    ),
    setResourceManifests(list: ResourceUiManifest[]) {
      resourceManifestsRef.value = [...list];
    },
    getSlotItems(slot: AdminSlotName): RegisteredAdminSlotItem[] {
      return slotsRef.value.get(slot) ?? [];
    },
    lookupMessage(locale: SupportedLocale, key: string): string | undefined {
      const map = pluginMessagesRef.value;
      const byLocale = map.get(locale);
      if (byLocale) {
        for (const dict of Object.values(byLocale)) {
          if (key in dict) return dict[key];
        }
      }
      if (locale !== "en") {
        const enDicts = map.get("en");
        if (enDicts) {
          for (const dict of Object.values(enDicts)) {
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

export const adminResourceNavItems = computed(() => getAdminPluginHost().resourceNavItems.value);

export function setAdminResourceManifests(list: ResourceUiManifest[]): void {
  getAdminPluginHost().setResourceManifests(list);
}

export function getAdminSlotItems(slot: AdminSlotName): RegisteredAdminSlotItem[] {
  return getAdminPluginHost().getSlotItems(slot);
}

export const adminRootComponents = computed(() =>
  getAdminSlotItems("root:overlay").map((item) => item.component),
);

export function lookupAdminPluginMessage(locale: SupportedLocale, key: string): string | undefined {
  return getAdminPluginHost().lookupMessage(locale, key);
}
export type { AdminPluginDefinition };
