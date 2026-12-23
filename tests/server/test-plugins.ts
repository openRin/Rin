import authServerPlugin from "@openrin/plugin-auth/server";
import type { ServerPluginDefinition } from "@openrin/plugin-kernel/server";
import mcpServerPlugin from "@openrin/plugin-mcp/server";
import modulesServerPlugin from "@openrin/plugin-modules/server";
import notificationsServerPlugin from "@openrin/plugin-notifications/server";
import themesServerPlugin from "@openrin/plugin-themes/server";
import type { RegisteredServerPluginEntry, RinEnv } from "@openrin/server";
import { handleQueue } from "@openrin/server/runtime";
import { BUNDLED_FEATURE_MANIFESTS } from "../../.rin/generated/feature-manifests.ts";
import aiSummaryServerPlugin from "../../plugins/ai-summary/src/server.ts";
import analyticsServerPlugin from "../../plugins/analytics/src/server.ts";
import analyticsInsightsServerPlugin from "../../plugins/analytics-insights/src/server.ts";
import categoriesServerPlugin from "../../plugins/categories/src/server.ts";
import commentsServerPlugin from "../../plugins/comments/src/server.ts";
import entriesServerPlugin from "../../plugins/entries/src/server.ts";
import friendsServerPlugin from "../../plugins/friends/src/server.ts";
import importerServerPlugin from "../../plugins/importer/src/server.ts";
import mediaServerPlugin from "../../plugins/media/src/server.ts";
import momentsServerPlugin from "../../plugins/moments/src/server.ts";
import r2MirrorServerPlugin from "../../plugins/r2-mirror/src/server.ts";
import revisionsServerPlugin from "../../plugins/revisions/src/server.ts";
import searchServerPlugin from "../../plugins/search/src/server.ts";
import tagsServerPlugin from "../../plugins/tags/src/server.ts";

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
      affectsPublicSite: BUNDLED_FEATURE_MANIFESTS.find((m) => m.id === plugin.id)
        ?.affectsPublicSite,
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
  categoriesServerPlugin,
  themesServerPlugin,
  commentsServerPlugin,
  searchServerPlugin,
  momentsServerPlugin,
  friendsServerPlugin,
  analyticsServerPlugin,
  analyticsInsightsServerPlugin,
  aiSummaryServerPlugin,
  importerServerPlugin,
  notificationsServerPlugin,
  r2MirrorServerPlugin,
  revisionsServerPlugin,
  modulesServerPlugin,
  mcpServerPlugin,
].map(toEntry);

export interface MockTaskQueue {
  messages: Array<{ body: unknown; attempts: number; ack: () => void; retry: () => void }>;
  binding: Queue<unknown>;
}

export function createMockTaskQueue(): MockTaskQueue {
  const messages: MockTaskQueue["messages"] = [];
  const binding = {
    async send(body: unknown) {
      messages.push({ body, attempts: 1, ack() {}, retry() {} });
    },
    async sendBatch(items: Iterable<MessageSendRequest<unknown>>) {
      for (const it of items) {
        messages.push({ body: it.body, attempts: 1, ack() {}, retry() {} });
      }
    },
  } as unknown as Queue<unknown>;
  return { messages, binding };
}

export async function drainMockTaskQueue(queue: MockTaskQueue, env: RinEnv) {
  let lastResult: { invalidated: boolean } = { invalidated: false };
  while (queue.messages.length > 0) {
    const batch = queue.messages.splice(0, queue.messages.length);
    lastResult = await handleQueue(
      { messages: batch } as unknown as MessageBatch<unknown>,
      env,
      {} as ExecutionContext,
      TEST_BUILTIN_PLUGINS,
    );
  }
  return lastResult;
}
