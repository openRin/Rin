# Feature Modules & Server

Rin runs plugins on `@openrin/plugin-kernel` and `@openrin/edge-core`. Declare flat top-level entry keys (`server`, `ssr`, `admin`, `configSchema`, `migrations`) in `rin.plugin.json` for DI, declarative admin tables, `<cf-live>` fragments, and automatic teardown.

## Server Entrypoint (`server`)

Build server plugins with `defineServerPlugin`. Always pass every returned `Disposer` to `ctx.onDispose(...)` so disabling the plugin unregisters resources in LIFO order.

```ts
import { Router } from "@openrin/contracts/router";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";

export default defineServerPlugin({
  id: "guestbook",
  inject: { required: ["router", "db"], optional: ["mcp"] },
  apply(ctx) {
    const router = ctx.require("router");
    const kv = ctx.require("db").kv("guestbook");

    // Mounted externally at /api/v1/guestbook/*
    const app = new Router();
    app.get("/messages", async (c) => {
      const items = (await kv.get<string[]>("messages")) ?? [];
      return c.json({ items });
    });
    ctx.onDispose(router.route("/v1/guestbook", app));

    // Optional MCP integration: auto-registers and disposes with mcp plugin
    ctx.inject(["mcp"], (s) => {
      const mcp = s.require("mcp");
      return mcp.registerApiTool({
        name: "guestbook_list",
        description: "List guestbook messages",
        inputSchema: { type: "object", properties: {} },
        method: "GET",
        path: "/v1/guestbook/messages",
      });
    });
  },
  async onUninstall({ kv }) {
    // Runs on Purge before host drops ownedTables, KV, config & migrations
    await kv.delete("last_sync_at");
  },
});
```

## Server Capability Selection

| Need | API / Service | Notes |
| :--- | :--- | :--- |
| Mount HTTP routes | `router.route(prefix, sub)` / `router.lazy(prefix, loader)` | Use `/v1/...` prefix; served publicly at `/api/v1/...` |
| Isolated plugin KV | `db.kv(pluginId)` (`get` / `set` / `delete` / `list`) | Kept on disable; deleted on Purge |
| Cross-plugin events | `ctx.on(event, handler)` | Declare in `serverCapabilities.events` for AOT activation |
| Shared / optional DI | `ctx.provide(name, svc)` + `ctx.inject([deps], cb)` | Ideal for `mcp`, `queue`, `notifier`, `resources` |
| Zero-Vue Admin CRUD | `resources.register(pluginId, spec)` (`@openrin/edge-core/resources`) | Generates `/resources/:pluginId/:resourceId` & REST API |
| Dynamic edge fragments | `LiveEngineService` (`@openrin/edge-core/live`) | Serves `<cf-live>` fragments inside cached pages |
| Edge/static cache scope | `@openrin/server/cache-scope` | Use `cacheScopeMiddleware`, `setCacheScope`, `resourceCacheScope`, `skipD1Bookmark` |
| Settings section | `ctx.on("admin:settings-sections", ...)` | Registers `AdminSettingsSection` (`read` / `write` / `afterWrite`) |
| Email / Queue / Notify | `email.register` / `queue.register` / `notifier.registerProvider` | Declare corresponding names in `serverCapabilities.services` |

> Import server helpers from leaf subpaths: `@openrin/server/auth`, `@openrin/server/errors`, `@openrin/server/task-queue`, `@openrin/server/cache-scope`, and `@openrin/server/utils`.

## SSR Entrypoint (`ssr`)

Use `defineSsrPlugin` to add nav items, custom pages, slots, and page-batch extensions:

```tsx
/** @jsxImportSource @openrin/jsx */
import { defineSsrPlugin } from "@openrin/plugin-kernel/ssr";
import type { RinTheme, ThemeSiteViewModel } from "@openrin/theme-sdk";
import { Container, Heading, Text } from "@openrin/ui/ssr";

export default defineSsrPlugin({
  id: "guestbook",
  inject: ["ssr"],
  apply(ctx) {
    const ssr = ctx.require("ssr");

    ctx.onDispose(
      ssr.addNavItem(() => ({ label: "Guestbook", path: "/guestbook" }), { order: 35 }),
    );

    ctx.onDispose(
      ssr.addPage<{ count: number }>({
        id: "guestbook",
        match: (path) => (path === "/guestbook" ? {} : null),
        load: async () => ({ data: { count: 0 } }),
        render: ({ data, theme, site, render, slots }) => {
          const Layout = (theme as unknown as RinTheme).Layout;
          return (
            <Layout
              site={site as unknown as ThemeSiteViewModel}
              render={render as never}
              headerActions={slots.headerActions as never}
              title="Guestbook"
            >
              <Container>
                <Heading level={1}>Guestbook</Heading>
                <Text>Messages: {data.count}</Text>
              </Container>
            </Layout>
          );
        },
      }),
    );
  },
});
```

- **Shared theme layout**: Every theme exports `Layout`, so plugin pages automatically inherit the active header, footer, and styling.
- **Slot injection (`ssr.addSlot`)**: Targets shared page areas and entry slots (`entry:meta`, `entry:before-content`, `entry:after-prose`, `entry:after-content`); `entry:after-prose` renders right below article prose before tags and comments.
- **Single-batch extension (`ssr.extendPageBatch`)**: Extends `"entries"` and `"entry"` D1 batches (supports `filter`, `afterBatch`, and optional `ssrMedia`) to avoid serial round trips.

## Plugin-Local i18n & Styling

- **Local `src/i18n/`**: Keep `zh-CN`, `zh-TW`, `en`, and `ja` dictionaries inside your plugin. Register Admin locales lazily via `admin.addLocaleLoader(loadPluginAdminLocale)` and server error strings in `src/server.ts`—do not couple keys into `@openrin/i18n`.
- **Design tokens**: Consume global `var(--rin-*)` CSS custom properties directly in `.less` and Vue `<style lang="less">`. **Never** write bare `@import "@openrin/ui/styles/*.less"`.

## Config Schema & D1 Migrations

- **`configSchema`**: Export `PluginConfigField[]` (`string`, `textarea`, `secret`, `number`, `boolean`, `select`, `multiselect`, `stringArray`, `url`, `color`, `group`). Admin renders the form automatically and masks `secret` fields.
- **`migrations`**: Point to a TypeScript module exporting `readonly PluginMigration[]` (e.g. `./src/migrations.ts`). Tables stay intact when disabled and drop automatically on Purge.
