import { defineRinAppConfig } from "@openrin/cli";
import { BLOG_LOCKED_PLUGINS } from "./packages/preset-blog/src/index.ts";

export default defineRinAppConfig({
  adminTitle: "Rin Admin",
  extraIslandTriggerSelector: "[data-rin-new-comment], [data-rin-comment-reply-id]",
  workerHooksModule: "./worker-hooks.ts",
  postDeployHookModule: "./scripts/deploy-hooks.ts",
  plugins: [
    "@openrin/theme-classic",
    "@openrin/plugin-admin-console",
    "@openrin/plugin-auth",
    "plugins/entries",
    "plugins/media",
    "@openrin/plugin-renderer-jsx",
    "@openrin/plugin-themes",
    "plugins/tags",
    "plugins/categories",
    "plugins/comments",
    "plugins/search",
    "plugins/moments",
    "plugins/friends",
    "plugins/analytics",
    "plugins/analytics-insights",
    "plugins/ai-summary",
    "plugins/importer",
    "@openrin/plugin-notifications",
    "@openrin/plugin-modules",
    "@openrin/plugin-mcp",
    "plugins/r2-mirror",
    "plugins/revisions",
  ],
  lockedPlugins: BLOG_LOCKED_PLUGINS,
});
