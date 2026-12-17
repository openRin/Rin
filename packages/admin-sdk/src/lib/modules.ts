import { BUILTIN_FEATURE_MANIFESTS, type ModuleStateMap } from "@openrin/contracts";
import { ref } from "vue";
import { reconcileAdminPlugins } from "./admin-kernel.ts";

function buildDefaultModuleStates(): ModuleStateMap {
  const defaults: Record<string, boolean> = {};
  for (const manifest of BUILTIN_FEATURE_MANIFESTS) {
    defaults[manifest.id] = manifest.defaultEnabled;
  }
  return defaults as ModuleStateMap;
}

export const moduleStates = ref<ModuleStateMap>(buildDefaultModuleStates());
export const hasLoadedModuleStates = ref(false);

export function setModuleStates(next: Record<string, boolean>): Promise<void> {
  const merged = {
    ...moduleStates.value,
    ...next,
  } as ModuleStateMap;
  moduleStates.value = merged;
  hasLoadedModuleStates.value = true;
  return reconcileAdminPlugins(merged);
}

export function isModuleEnabled(featureId: string): boolean {
  return moduleStates.value[featureId] !== false;
}
