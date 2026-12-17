import {
  BUILTIN_FEATURE_MANIFESTS,
  type FeatureManifest,
  type ModuleStateMap,
} from "@openrin/contracts/lite";

const MODULE_ID_RE = /^[a-z0-9][a-z0-9-]{1,48}$/;
const EMPTY_LOCKED_SET: ReadonlySet<string> = new Set();

let lastRawEnv: string | undefined;
let lastParsedEnvSet: ReadonlySet<string> = EMPTY_LOCKED_SET;

export function parseLockedEnvIds(rawEnv?: string): ReadonlySet<string> {
  if (!rawEnv) {
    return EMPTY_LOCKED_SET;
  }
  if (rawEnv === lastRawEnv) {
    return lastParsedEnvSet;
  }
  const locked = new Set<string>();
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
  lastRawEnv = rawEnv;
  lastParsedEnvSet = locked;
  return locked;
}

export function parseLockedModuleIds(
  rawEnv?: string,
  manifests: readonly FeatureManifest[] = [],
  staticLockedIds: readonly string[] = [],
): Set<string> {
  const locked = new Set<string>(staticLockedIds);
  for (const manifest of manifests) {
    if (manifest.locked) {
      locked.add(manifest.id);
    }
  }
  if (rawEnv) {
    for (const id of parseLockedEnvIds(rawEnv)) {
      locked.add(id);
    }
  }
  return locked;
}

export function getDefaultModuleStates(
  extraManifests: readonly FeatureManifest[] = [],
): ModuleStateMap {
  const states = {} as ModuleStateMap;
  for (const feature of BUILTIN_FEATURE_MANIFESTS) {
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

export function resolveBundledModuleStates(
  overrides?: Partial<Record<string, boolean>> | null,
  bundledManifests: readonly FeatureManifest[] = [],
  lockedIds?: ReadonlySet<string>,
): ModuleStateMap {
  if (bundledManifests.length === 0) {
    return resolveModuleStates(overrides, [], lockedIds);
  }
  const states = {} as ModuleStateMap;
  const allowed = new Set<string>();
  for (const feature of bundledManifests) {
    states[feature.id] = feature.defaultEnabled;
    allowed.add(feature.id);
  }
  if (overrides) {
    for (const [id, value] of Object.entries(overrides)) {
      if (typeof value === "boolean" && allowed.has(id)) {
        states[id] = value;
      }
    }
  }
  for (const feature of bundledManifests) {
    if (feature.locked) {
      states[feature.id] = true;
    }
  }
  if (lockedIds) {
    for (const id of lockedIds) {
      if (allowed.has(id)) {
        states[id] = true;
      }
    }
  }
  return states;
}
