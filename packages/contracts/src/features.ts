export const FEATURE_IDS = [
  "comments",
  "search",
  "moments",
  "friends",
  "analytics",
  "ai-summary",
  "importer",
] as const;

export type FeatureId = (typeof FEATURE_IDS)[number];

export type FeatureSlot =
  "header:actions" | "nav:primary" | "entry:after-content" | "entry:meta" | "admin:sidebar";

export interface FeatureManifest {
  id: FeatureId;
  name: string;
  description: string;
  defaultEnabled: boolean;
  slots: readonly FeatureSlot[];
  navPath?: string;
}

export type ModuleStateMap = Record<FeatureId, boolean>;
