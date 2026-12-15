import {
  BUILTIN_FEATURE_MANIFESTS,
  FEATURE_IDS,
  type FeatureId,
  type FeatureManifest,
  type ModuleStateMap,
} from "@rin/contracts/lite";

export const BUILTIN_FEATURES: readonly FeatureManifest[] = BUILTIN_FEATURE_MANIFESTS;

export function getDefaultModuleStates(): ModuleStateMap {
  const states = {} as ModuleStateMap;
  for (const feature of BUILTIN_FEATURES) {
    states[feature.id] = feature.defaultEnabled;
  }
  return states;
}

export function resolveModuleStates(
  overrides?: Partial<Record<FeatureId, boolean>> | null,
): ModuleStateMap {
  const defaults = getDefaultModuleStates();
  if (!overrides) {
    return defaults;
  }
  for (const id of FEATURE_IDS) {
    if (typeof overrides[id] === "boolean") {
      defaults[id] = overrides[id];
    }
  }
  return defaults;
}

export function isFeatureEnabled(featureId: FeatureId, states: ModuleStateMap): boolean {
  return states[featureId] === true;
}

export function getFeatureManifest(featureId: FeatureId): FeatureManifest | undefined {
  return BUILTIN_FEATURES.find((item) => item.id === featureId);
}
