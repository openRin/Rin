import type { PluginConfigSchema } from "./schema.ts";
import type { Disposer, PluginDefinition } from "./types.ts";

export type AdminSlotName =
  | "dashboard:widgets"
  | "editor:toolbar"
  | "editor:sidebar"
  | "editor:actions"
  | "editor:meta"
  | "settings:tabs"
  | "settings:sections"
  | "header:actions"
  | "shell:notices"
  | "root:overlay"
  | (string & {});

export interface AdminNavItemDefinition {
  readonly id: string;
  readonly to: string;
  readonly label?: string;
  readonly labelKey?: string;
  readonly icon: unknown;
  readonly section?: "content" | "appearance" | "system" | (string & {});
  readonly order?: number;
  readonly adminOnly?: boolean;
  readonly featureId?: string;
}

export interface AdminRouteDefinition {
  readonly name: string;
  readonly path: string;
  readonly component: unknown;
  readonly meta?: Record<string, unknown>;
}

export interface AdminSlotDefinition {
  readonly id: string;
  readonly component: unknown;
  readonly order?: number;
  readonly props?: Record<string, unknown>;
}

export interface AdminRegistryService {
  readonly locale: { readonly value: string };
  addNavItem(item: AdminNavItemDefinition): Disposer;
  addRoute(route: AdminRouteDefinition): Disposer;
  addSlot(slot: AdminSlotName, def: AdminSlotDefinition): Disposer;
  addMessages(locale: string, messages: Record<string, unknown>): Disposer;
  registerConfigSchema(pluginId: string, schema: PluginConfigSchema): Disposer;
}

declare module "./types.ts" {
  interface Services {
    admin: AdminRegistryService;
  }
}

export interface AdminPluginDefinition<TConfig = Record<string, unknown>>
  extends PluginDefinition<TConfig> {
  readonly id: string;
  readonly configSchema?: PluginConfigSchema;
}

export function defineAdminPlugin<TConfig = Record<string, unknown>>(
  def: AdminPluginDefinition<TConfig>,
): AdminPluginDefinition<TConfig> {
  return def;
}
