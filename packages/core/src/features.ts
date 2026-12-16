import {
  BUILTIN_FEATURE_MANIFESTS,
  type FeatureManifest,
  type ModuleStateMap,
} from "@openrin/contracts/lite";

const MODULE_ID_RE = /^[a-z0-9][a-z0-9-]{1,48}$/;

export const BUILTIN_FEATURES: readonly FeatureManifest[] = BUILTIN_FEATURE_MANIFESTS;

export function parseLockedModuleIds(
  rawEnv?: string,
  manifests: readonly FeatureManifest[] = [],
): Set<string> {
  const locked = new Set<string>();
  for (const manifest of manifests) {
    if (manifest.locked) {
      locked.add(manifest.id);
    }
  }
  if (!rawEnv) {
    return locked;
  }
  const tokens = rawEnv
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"))
    .flatMap((line) => line.split(/[,;\s]+/))
    .map((item) => item.trim())
    .filter(Boolean);
  for (const token of tokens) {
    if (MODULE_ID_RE.test(token)) {
      locked.add(token);
    }
  }
  return locked;
}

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
  lockedIds?: ReadonlySet<string>,
): ModuleStateMap {
  const defaults = getDefaultModuleStates(extraManifests);
  if (overrides) {
    for (const [id, value] of Object.entries(overrides)) {
      if (typeof value === "boolean") {
        defaults[id] = value;
      }
    }
  }
  for (const feature of extraManifests) {
    if (feature.locked) {
      defaults[feature.id] = true;
    }
  }
  if (lockedIds) {
    for (const id of lockedIds) {
      defaults[id] = true;
    }
  }
  return defaults;
}
