import { defineRinAppConfig, type RinAppConfig } from "@openrin/cli";

export const BLOG_PLUGINS = [
  "@openrin/theme-classic",
  "@openrin/plugin-admin-console",
  "@openrin/plugin-auth",
  "@openrin/plugin-turnstile",
  "@openrin/plugin-oauth-github",
  "@openrin/plugin-entries",
  "@openrin/plugin-media",
  "@openrin/plugin-renderer-jsx",
  "@openrin/plugin-themes",
  "@openrin/plugin-tags",
  "@openrin/plugin-categories",
  "@openrin/plugin-comments",
  "@openrin/plugin-search",
  "@openrin/plugin-moments",
  "@openrin/plugin-friends",
  "@openrin/plugin-analytics",
  "@openrin/plugin-analytics-insights",
  "@openrin/plugin-ai-summary",
  "@openrin/plugin-importer",
  "@openrin/plugin-notifications",
  "@openrin/plugin-modules",
  "@openrin/plugin-mcp",
  "@openrin/plugin-r2-mirror",
  "@openrin/plugin-revisions",
] as const;

export const BLOG_LOCKED_PLUGINS = [
  "admin-console",
  "auth",
  "entries",
  "renderer-jsx",
  "modules",
] as const;

export function defineBlogAppConfig(overrides: Partial<RinAppConfig> = {}): RinAppConfig {
  return defineRinAppConfig({
    adminTitle: "Rin Admin",
    extraIslandTriggerSelector: "[data-rin-new-comment], [data-rin-comment-reply-id]",
    pluginResolveFrom: "@openrin/preset-blog",
    workerHooksModule: "@openrin/preset-blog/worker-hooks",
    postDeployHookModule: "@openrin/preset-blog/deploy-hooks",
    plugins: BLOG_PLUGINS,
    lockedPlugins: BLOG_LOCKED_PLUGINS,
    ...overrides,
  });
}

export type { RinAppConfig };
