export const FEATURE_IDS = [
  "tags",
  "comments",
  "search",
  "moments",
  "friends",
  "analytics",
  "analytics-insights",
  "ai-summary",
  "importer",
  "notifications",
  "mcp",
] as const;

import type { LocalizedMetaMap } from "./localized-meta.ts";

export type FeatureId = (typeof FEATURE_IDS)[number];

export type FeatureSlot =
  | "header:actions"
  | "nav:primary"
  | "entry:after-content"
  | "entry:meta"
  | "admin:sidebar"
  | "admin:dashboard"
  | "editor:actions"
  | "editor:meta"
  | (string & {});

export interface FeatureManifest {
  id: string;
  name: string;
  description: string;
  i18n?: LocalizedMetaMap;
  defaultEnabled: boolean;
  slots: readonly FeatureSlot[];
  navPath?: string;
  community?: boolean;
  locked?: boolean;
  version?: string;
}

export type ModuleStateMap = Record<FeatureId, boolean> & Record<string, boolean>;

export const BUILTIN_FEATURE_MANIFESTS: readonly FeatureManifest[] = [
  {
    id: "tags",
    name: "Tags",
    description: "Entry tagging, tag cloud directory, and tag-based filtering",
    version: "1.0.0",
    defaultEnabled: true,
    slots: ["nav:primary", "editor:meta"],
    navPath: "/tags",
  },
  {
    id: "comments",
    name: "Comments",
    description: "Guest and member discussions with moderation and webhook notifications",
    version: "1.0.0",
    defaultEnabled: true,
    slots: ["entry:after-content", "admin:sidebar"],
  },
  {
    id: "search",
    name: "Full-Text Search",
    description: "Multi-lingual D1 FTS5 full-text search across entries",
    version: "1.0.0",
    defaultEnabled: true,
    slots: ["header:actions", "nav:primary"],
    navPath: "/search",
  },
  {
    id: "moments",
    name: "Moments",
    description: "Lightweight short-form status stream and microblog",
    version: "1.0.0",
    defaultEnabled: true,
    slots: ["nav:primary", "admin:sidebar"],
    navPath: "/moments",
  },
  {
    id: "friends",
    name: "Friends",
    description: "Blogroll links, public application flow, and optional Cron health checks",
    version: "1.0.0",
    defaultEnabled: true,
    slots: ["nav:primary", "admin:sidebar"],
    navPath: "/friends",
  },
  {
    id: "analytics",
    name: "Analytics",
    description: "Privacy-first PV counter and HyperLogLog UV estimation",
    version: "1.0.0",
    defaultEnabled: true,
    slots: ["entry:meta"],
  },
  {
    id: "analytics-insights",
    name: "Analytics Insights",
    description: "Time-series stacked charts for visits and comments with tiered auto-compaction",
    version: "1.0.0",
    defaultEnabled: true,
    slots: ["admin:dashboard"],
  },
  {
    id: "ai-summary",
    name: "AI Summary",
    description: "OpenAI-compatible entry summaries via Cloudflare Queue",
    version: "1.0.0",
    defaultEnabled: false,
    slots: ["entry:meta", "editor:actions"],
  },
  {
    id: "importer",
    name: "Data Importer",
    description: "Import from Markdown, WordPress XML, or Rin JSON exports",
    version: "1.0.0",
    defaultEnabled: true,
    slots: ["admin:sidebar"],
  },
  {
    id: "notifications",
    name: "Notifications",
    description:
      "Unified notification hub supporting Webhook, Resend, Cloudflare Email, and plugin channels",
    version: "1.0.0",
    defaultEnabled: true,
    slots: ["admin:sidebar"],
  },
  {
    id: "mcp",
    name: "MCP Server",
    description: "Model Context Protocol endpoint and extensible plugin tool registry",
    version: "1.0.0",
    defaultEnabled: true,
    slots: [],
  },
] as const;
