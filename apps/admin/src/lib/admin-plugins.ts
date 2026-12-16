import { type App, type Component, markRaw, type Ref, shallowRef } from "vue";
import type { Router } from "vue-router";

export interface RinAdminPluginContext {
  app: App;
  router: Router;
  locale: Readonly<Ref<string>>;
  addRootComponent: (component: Component) => void;
}

export interface RinAdminPlugin {
  id: string;
  install: (ctx: RinAdminPluginContext) => void;
}

export const adminRootComponents = shallowRef<Component[]>([]);

export function installAdminPlugins(
  plugins: readonly RinAdminPlugin[],
  ctx: Omit<RinAdminPluginContext, "addRootComponent">,
): void {
  const addRootComponent = (component: Component) => {
    adminRootComponents.value = [...adminRootComponents.value, markRaw(component)];
  };
  for (const plugin of plugins) {
    plugin.install({ ...ctx, addRootComponent });
  }
}
