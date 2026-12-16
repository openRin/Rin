import { BUILTIN_FEATURE_MANIFESTS } from "@openrin/contracts";
import type { ServerPluginDefinition } from "@openrin/plugin-kernel/server";
import type { RegisteredServerPluginEntry } from "../plugin-host.ts";
import type { McpAppDispatch } from "../routes/mcp.ts";
import { AI_SUMMARY_CONFIG_SCHEMA } from "./ai-summary/server.ts";
import { ANALYTICS_MIGRATIONS } from "./analytics/server.ts";
import { ANALYTICS_INSIGHTS_MIGRATIONS } from "./analytics-insights/server.ts";
import { COMMENTS_MIGRATIONS } from "./comments/server.ts";
import { FRIENDS_MIGRATIONS } from "./friends/server.ts";
import { MOMENTS_MIGRATIONS } from "./moments/server.ts";
import { SEARCH_MIGRATIONS } from "./search/server.ts";
import { TAGS_MIGRATIONS } from "./tags/server.ts";

function manifestOf(id: string) {
  const found = BUILTIN_FEATURE_MANIFESTS.find((m) => m.id === id);
  if (!found) throw new Error(`Missing built-in manifest for "${id}"`);
  return found;
}

export function createBuiltinServerPlugins(
  mcpDispatch: McpAppDispatch,
): RegisteredServerPluginEntry[] {
  return [
    {
      id: "auth",
      defaultEnabled: true,
      locked: true,
      manifest: {
        id: "auth",
        name: "Authentication & Users",
        description: "Session authentication, OAuth, API tokens, users, and initial setup",
        version: "1.0.0",
        slots: [],
        defaultEnabled: true,
        locked: true,
      },
      load: () =>
        import("./auth/server.ts").then((m) => m.default as unknown as ServerPluginDefinition),
    },
    {
      id: "entries",
      defaultEnabled: true,
      locked: true,
      manifest: {
        id: "entries",
        name: "Entries & Pages",
        description: "Multilingual posts, pages, and AI entry translation",
        version: "1.0.0",
        slots: [],
        defaultEnabled: true,
        locked: true,
      },
      load: () =>
        import("./entries/server.ts").then((m) => m.default as unknown as ServerPluginDefinition),
    },
    {
      id: "media",
      defaultEnabled: true,
      locked: true,
      manifest: {
        id: "media",
        name: "Media Library",
        description: "Media asset uploads, variants, and storage management",
        version: "1.0.0",
        slots: [],
        defaultEnabled: true,
        locked: true,
      },
      load: () =>
        import("./media/server.ts").then((m) => m.default as unknown as ServerPluginDefinition),
    },
    {
      id: "mcp",
      defaultEnabled: true,
      manifest: manifestOf("mcp"),
      load: async () => {
        const { createMcpServerPlugin } = await import("./mcp/server.ts");
        return createMcpServerPlugin(mcpDispatch) as unknown as ServerPluginDefinition;
      },
    },
    {
      id: "tags",
      defaultEnabled: true,
      manifest: manifestOf("tags"),
      migrations: TAGS_MIGRATIONS,
      load: () =>
        import("./tags/server.ts").then((m) => m.default as unknown as ServerPluginDefinition),
    },
    {
      id: "comments",
      defaultEnabled: true,
      manifest: manifestOf("comments"),
      migrations: COMMENTS_MIGRATIONS,
      load: () =>
        import("./comments/server.ts").then((m) => m.default as unknown as ServerPluginDefinition),
    },
    {
      id: "search",
      defaultEnabled: true,
      manifest: manifestOf("search"),
      migrations: SEARCH_MIGRATIONS,
      load: () =>
        import("./search/server.ts").then((m) => m.default as unknown as ServerPluginDefinition),
    },
    {
      id: "moments",
      defaultEnabled: true,
      manifest: manifestOf("moments"),
      migrations: MOMENTS_MIGRATIONS,
      load: () =>
        import("./moments/server.ts").then((m) => m.default as unknown as ServerPluginDefinition),
    },
    {
      id: "friends",
      defaultEnabled: true,
      manifest: manifestOf("friends"),
      migrations: FRIENDS_MIGRATIONS,
      load: () =>
        import("./friends/server.ts").then((m) => m.default as unknown as ServerPluginDefinition),
    },
    {
      id: "analytics",
      defaultEnabled: true,
      manifest: manifestOf("analytics"),
      migrations: ANALYTICS_MIGRATIONS,
      load: () =>
        import("./analytics/server.ts").then((m) => m.default as unknown as ServerPluginDefinition),
    },
    {
      id: "analytics-insights",
      defaultEnabled: true,
      manifest: manifestOf("analytics-insights"),
      migrations: ANALYTICS_INSIGHTS_MIGRATIONS,
      load: () =>
        import("./analytics-insights/server.ts").then(
          (m) => m.default as unknown as ServerPluginDefinition,
        ),
    },
    {
      id: "ai-summary",
      defaultEnabled: false,
      manifest: manifestOf("ai-summary"),
      loadConfigSchema: async () => AI_SUMMARY_CONFIG_SCHEMA,
      load: () =>
        import("./ai-summary/server.ts").then(
          (m) => m.default as unknown as ServerPluginDefinition,
        ),
    },
    {
      id: "importer",
      defaultEnabled: true,
      manifest: manifestOf("importer"),
      load: () =>
        import("./importer/server.ts").then((m) => m.default as unknown as ServerPluginDefinition),
    },
  ];
}
