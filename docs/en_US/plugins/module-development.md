# Feature Modules & Server

Rin runs plugins on `@openrin/plugin-kernel` and `@openrin/edge-core`. Plugins split their code into `server`, `ssr`, `admin`, `configSchema`, and `migrations` entrypoints, with built-in support for service injection, live fragments, declarative admin resources, and automatic cleanup on disable.

## Server Entry (`entries.server`)

Use `defineServerPlugin` to extend the Worker backend. Pass every disposer returned by a registration call to `ctx.onDispose(...)` so disabling the plugin cleans everything up in reverse order.

```ts
import { Router } from "@openrin/contracts/router";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";

export default defineServerPlugin({
  id: "guestbook",
  inject: ["server"],
  apply(ctx, config) {
    const server = ctx.require("server");

    // Mount routes under /api/v1/plugins/guestbook/*
    const app = new Router();
    app.get("/messages", async (c) => {
      const items = (await server.kv.get<string[]>("messages")) ?? [];
      return c.json({ items });
    });
    ctx.onDispose(server.mountRoutes("/api/v1/plugins/guestbook", app));

    // Optional MCP integration: registers when mcp is active, cleans up when disabled
    ctx.inject(["mcp"], (s) => {
      const mcp = s.require("mcp");
      return mcp.registerApiTool({
        name: "guestbook_list",
        description: "List guestbook messages",
        inputSchema: { type: "object", properties: {} },
        endpoint: "/api/v1/plugins/guestbook/messages",
      });
    });
  },
  async onUninstall({ db, kv }) {
    // Called on Purge before Rin drops plugin-owned tables, KV keys, settings, and migration records
  },
});
```

Common server capabilities:

- `server.mountRoutes(prefix, router)`: Mounts plugin API routes.
- `server.kv`: Isolated per-plugin KV store (`get`, `set`, `delete`, `list`).
- `server.on(event, handler)`: Subscribes to core events such as `entry:published`, `entry:deleted`, and `comment:created`.
- `ctx.provide` and `ctx.inject`: Expose shared services, or declare required dependencies (top-level `inject` array) and optional reactive dependencies (`ctx.inject([...], cb)` inside `apply`). Built-in plugins such as `comments`, `moments`, `friends`, `search`, and `analytics` integrate with `mcp` this way.
- `resources.register(pluginId, spec)` (`@openrin/edge-core/resources`): Exposes a plugin-owned D1 table as a full Admin CRUD page and `/api/v1/admin/resources/*` API without writing Vue boilerplate.
- `@openrin/edge-core/live`: Register dynamic `<cf-live>` fragments with `live.fragment()`.
- `@openrin/server/cache-scope` (`cacheScopeMiddleware`, `setCacheScope`, `resourceCacheScope`, `getCacheScope`, `isStaticSyncDeferred`, `skipD1Bookmark`): Declare typed edge and static page cache invalidation scopes on mutating routes without hardcoding raw header strings. (Import server helpers from leaf `@openrin/server/*` subpaths such as `@openrin/server/auth`, `@openrin/server/errors`, `@openrin/server/task-queue`, and `@openrin/server/utils`.)
- `ctx.on("admin:settings-sections", ...)`: Register a declarative `AdminSettingsSection` (`read`, `write`, `afterWrite`) to expose plugin-owned settings through `GET/PATCH /v1/admin/settings` (`sections.<id>`). Declare `"admin:settings-sections"` in `rin.plugin.json` `serverCapabilities.events` for AOT on-demand activation.
- `email.register(id, handler)`: Inject `"email"` to handle inbound Cloudflare Email Routing messages (declare `"email"` in `serverCapabilities.services` for AOT dispatch).
- `notifier.registerProvider(...)` / `notifier.registerEvent(...)`: Register custom delivery providers or subscribable events with the unified Notification Hub, and dispatch asynchronously via `notifier.enqueue(event, payload)`.

## SSR Entry (`entries.ssr`)

Use `defineSsrPlugin` to add public navigation items, custom SSR pages, slot widgets, and client islands:

```tsx
/** @jsxImportSource @openrin/jsx */
import { defineSsrPlugin } from "@openrin/plugin-kernel/ssr";
import { Container, Heading, Text } from "@openrin/ui/ssr";

export default defineSsrPlugin({
  id: "guestbook",
  inject: ["ssr"],
  apply(ctx) {
    const ssr = ctx.require("ssr");

    ctx.onDispose(
      ssr.addNavItem((site) => ({ label: "Guestbook", path: "/guestbook" }), { order: 35 }),
    );

    ctx.onDispose(
      ssr.addPage({
        id: "guestbook",
        pattern: "/guestbook",
        load: async () => ({ count: 0 }),
        render: ({ theme, site, loaded }) => (
          <theme.Layout site={site} title="Guestbook" path="/guestbook">
            <Container>
              <Heading level={1}>Guestbook</Heading>
              <Text>Messages: {loaded.count}</Text>
            </Container>
          </theme.Layout>
        ),
      }),
    );
  },
});
```

Every theme exports a shared `Layout` component so plugin SSR pages inherit the active theme's header, footer, and styling automatically. Plugins can inject UI via `ssr.addSlot(...)` into universal layout slots and entry detail slots (`entry:meta`, `entry:before-content`, `entry:after-prose`, `entry:after-content`), with `entry:after-prose` receiving entry and site context right below `.rin-prose` and above tags and comments. Plugins can also enrich shared post/page SSR queries in a single D1 batch via `ssr.extendPageBatch("entries" | "entry", contributor)` (supporting `filter` SQL clauses and post-batch `afterBatch` hooks, plus the optional `ssrMedia` service for media variant hydration).

## Plugin-Local i18n and Styling

- **Plugin-local `src/i18n/`**: Keep each plugin's translations (`zh-CN`, `zh-TW`, `en`, `ja`) inside `src/i18n/`. In `src/admin.ts`, register lazy Admin dictionaries with `ctx.onDispose(admin.addLocaleLoader(loadPluginAdminLocale))`; register server error messages in `src/server.ts` and load SSR/island strings locally without modifying `@openrin/i18n`.
- **Use `var(--rin-*)` directly**: Design tokens are loaded globally by the host. Reference `var(--rin-*)` CSS custom properties directly in plugin `.less` and Vue `<style lang="less">` blocks—do **not** write bare `@import "@openrin/ui/styles/*.less"`.

## Config Schema and D1 Migrations

- `entries.configSchema`: Exports `PluginConfigField[]` (`string`, `textarea`, `secret`, `number`, `boolean`, `select`, `multiselect`, `stringArray`, `url`, `color`, `group`). **Admin → Modules → Configure** generates the form automatically, masks `secret` values in API responses, and refreshes caches on save.
- `entries.migrations`: Directory of `.sql` migration files (for example `0001_init.sql`). Owned tables stay intact when the plugin is disabled and are dropped on Purge.
