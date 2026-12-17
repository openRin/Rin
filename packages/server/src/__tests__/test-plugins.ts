import type { ServerPluginDefinition } from "@openrin/plugin-kernel/server";
import adminConsoleServerPlugin from "../../../../plugins/admin-console/src/server.ts";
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
import modulesServerPlugin from "../../../../plugins/modules/src/server.ts";
import momentsServerPlugin from "../../../../plugins/moments/src/server.ts";
import notificationsServerPlugin from "../../../../plugins/notifications/src/server.ts";
import oauthGithubServerPlugin from "../../../../plugins/oauth-github/src/server.ts";
import searchServerPlugin from "../../../../plugins/search/src/server.ts";
import tagsServerPlugin from "../../../../plugins/tags/src/server.ts";
import turnstileServerPlugin from "../../../../plugins/turnstile/src/server.ts";
import type { RinEnv } from "../env.ts";
import type { RegisteredServerPluginEntry } from "../plugin-host.ts";
import { handleQueue } from "../runtime.ts";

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
  adminConsoleServerPlugin,
  authServerPlugin,
  turnstileServerPlugin,
  oauthGithubServerPlugin,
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
  notificationsServerPlugin,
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
