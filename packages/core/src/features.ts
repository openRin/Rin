import {
  FEATURE_IDS,
  type FeatureId,
  type FeatureManifest,
  type ModuleStateMap,
} from "@rin/contracts";

export const BUILTIN_FEATURES: readonly FeatureManifest[] = [
  {
    id: "comments",
    name: "Comments",
    description: "Guest and member discussions with moderation and webhook notifications",
    defaultEnabled: true,
    slots: ["entry:after-content", "admin:sidebar"],
  },
  {
    id: "search",
    name: "Full-Text Search",
    description: "Multi-lingual D1 FTS5 full-text search across entries",
    defaultEnabled: true,
    slots: ["header:actions", "nav:primary"],
    navPath: "/search",
  },
  {
    id: "moments",
    name: "Moments",
    description: "Lightweight short-form status stream and microblog",
    defaultEnabled: true,
    slots: ["nav:primary", "admin:sidebar"],
    navPath: "/moments",
  },
  {
    id: "friends",
    name: "Friends",
    description: "Blogroll links, public application flow, and optional Cron health checks",
    defaultEnabled: true,
    slots: ["nav:primary", "admin:sidebar"],
    navPath: "/friends",
  },
  {
    id: "analytics",
    name: "Analytics",
    description: "Privacy-first PV counter and HyperLogLog UV estimation",
    defaultEnabled: true,
    slots: ["entry:meta"],
  },
  {
    id: "ai-summary",
    name: "AI Summary",
    description: "OpenAI-compatible entry summaries via Queue or waitUntil fallback",
    defaultEnabled: false,
    slots: ["entry:meta"],
  },
  {
    id: "importer",
    name: "Data Importer",
    description: "Import data from Rin v0.3.x D1 exports, Markdown, or WordPress XML",
    defaultEnabled: true,
    slots: ["admin:sidebar"],
  },
] as const;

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
