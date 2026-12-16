import type { ServerPluginDefinition } from "@openrin/plugin-kernel/server";
import aiSummaryServerPlugin from "../../../../plugins/ai-summary/src/server.ts";
import analyticsServerPlugin from "../../../../plugins/analytics/src/server.ts";
import analyticsInsightsServerPlugin from "../../../../plugins/analytics-insights/src/server.ts";
import authServerPlugin from "../../../../plugins/auth/src/server.ts";
import commentsServerPlugin from "../../../../plugins/comments/src/server.ts";
import entriesServerPlugin from "../../../../plugins/entries/src/server.ts";
import friendsServerPlugin from "../../../../plugins/friends/src/server.ts";
import importerServerPlugin from "../../../../plugins/importer/src/server.ts";
import mcpServerPlugin from "../../../../plugins/mcp/src/server.ts";
import mediaServerPlugin from "../../../../plugins/media/src/server.ts";
import momentsServerPlugin from "../../../../plugins/moments/src/server.ts";
import searchServerPlugin from "../../../../plugins/search/src/server.ts";
import tagsServerPlugin from "../../../../plugins/tags/src/server.ts";
import type { RegisteredServerPluginEntry } from "../plugin-host.ts";

function toEntry(plugin: ServerPluginDefinition): RegisteredServerPluginEntry {
  return {
    id: plugin.id,
    defaultEnabled: plugin.defaultEnabled ?? true,
    manifest: {
      id: plugin.id,
      name: plugin.name ?? plugin.id,
      description: plugin.description ?? "",
      defaultEnabled: plugin.defaultEnabled ?? true,
      slots: [],
      community: false,
    },
    ...(plugin.migrations ? { migrations: plugin.migrations } : {}),
    load: () => plugin,
  };
}

export const TEST_BUILTIN_PLUGINS: readonly RegisteredServerPluginEntry[] = [
  authServerPlugin,
  entriesServerPlugin,
  mediaServerPlugin,
  tagsServerPlugin,
  commentsServerPlugin,
  searchServerPlugin,
  momentsServerPlugin,
  friendsServerPlugin,
  analyticsServerPlugin,
  analyticsInsightsServerPlugin,
  aiSummaryServerPlugin,
  importerServerPlugin,
  mcpServerPlugin,
].map(toEntry);
