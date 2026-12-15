import {
  BUILTIN_FEATURE_MANIFESTS,
  FEATURE_IDS,
  type FeatureManifest,
  type ModuleStateMap,
} from "@openrin/contracts/lite";

export const BUILTIN_FEATURES: readonly FeatureManifest[] = BUILTIN_FEATURE_MANIFESTS;

export function getDefaultModuleStates(
  extraManifests: readonly FeatureManifest[] = [],
): ModuleStateMap {
  const states = {} as ModuleStateMap;
  for (const feature of BUILTIN_FEATURES) {
    states[feature.id] = feature.defaultEnabled;
  }
  for (const feature of extraManifests) {
    states[feature.id] = feature.defaultEnabled;
  }
  return states;
}

export function resolveModuleStates(
  overrides?: Partial<Record<string, boolean>> | null,
  extraManifests: readonly FeatureManifest[] = [],
): ModuleStateMap {
  const defaults = getDefaultModuleStates(extraManifests);
  if (!overrides) {
    return defaults;
  }
  for (const [id, value] of Object.entries(overrides)) {
    if (typeof value === "boolean") {
      defaults[id] = value;
    }
  }
  for (const id of FEATURE_IDS) {
    if (typeof overrides[id] === "boolean") {
      defaults[id] = overrides[id];
    }
  }
  return defaults;
}

export function isFeatureEnabled(featureId: string, states: ModuleStateMap): boolean {
  return states[featureId] === true;
}

export function getFeatureManifest(featureId: string): FeatureManifest | undefined {
  return BUILTIN_FEATURES.find((item) => item.id === featureId);
}
