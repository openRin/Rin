# Feature Plugin Development Guide (v3)

Rin v3 is powered by `@openrin/plugin-kernel` and `@openrin/edge-core`. Plugins use split entrypoints (`server`, `ssr`, `admin`, `configSchema`, `migrations`) with `Service`, reactive `ctx.inject`, Tag-Based Static Engine, dual-mode `<cf-live>`, declarative Admin resources, and deterministic LIFO `Dispose`.

---

## 1. Server Entry (`entries.server`)

Use `defineServerPlugin` to extend the Worker backend. Pass every returned `Disposer` to `ctx.onDispose(...)` so disabling the plugin cleans up routes, listeners, and services in reverse order.

```ts
import { Router } from "@openrin/contracts/router";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";

export default defineServerPlugin({
  id: "guestbook",
  inject: ["server"],
  apply(ctx, config) {
    const server = ctx.require("server");

    // 1. Mount routes under /api/v1/plugins/guestbook/*
    const app = new Router();
    app.get("/messages", async (c) => {
      const items = (await server.kv.get<string[]>("messages")) ?? [];
      return c.json({ items });
    });
    ctx.onDispose(server.mountRoutes("/api/v1/plugins/guestbook", app));

    // 2. Optional MCP integration (auto-registers when mcp is active, auto-cleans when disabled)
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
    // Called on Purge before Rin drops plugin-owned tables, plugin_kv, config, and migration records
  },
});
```

### Server Capabilities

- **`server.mountRoutes(prefix, router)`**: Mounts plugin API routes.
- **`server.kv`**: Isolated per-plugin KV store backed by `plugin_kv` (`get`, `set`, `delete`, `list`).
- **`server.on(event, handler)`**: Subscribe to core lifecycle events (`entry:published`, `entry:deleted`, `comment:created`, etc.).
- **`ctx.provide` & `ctx.inject`**: Declare required dependencies via top-level `inject: [...]` or optional reactive dependencies via `ctx.inject([...], cb)` inside `apply`. Built-in plugins like `comments`, `moments`, `friends`, `search`, and `analytics` integrate with the `mcp` plugin this way.
- **`resources.register(pluginId, spec)` (`@openrin/edge-core/resources`)**: Expose any plugin-owned D1 table or custom adapter as a full Admin CRUD page and `/api/v1/admin/resources/*` API with zero Vue boilerplate.
- **Static & Live (`@openrin/edge-core/static` / `live`)**: Register cacheable pages with `staticEngine.page()` / `invalidate(tags)`, and zero-JS `<cf-live>` fragments with `live.fragment()`.

---

## 2. SSR Entry (`entries.ssr`)

Use `defineSsrPlugin` to add public navigation items, custom SSR pages, slot widgets, and client islands:

```tsx
/** @jsxImportSource @openrin/theme-sdk */
import { defineSsrPlugin } from "@openrin/plugin-kernel/ssr";
import { Container, Heading, Text } from "@openrin/theme-sdk";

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

> Themes (`kind: "theme"`) must export `Layout: (props: ThemeLayoutProps) => SsrNode` so any plugin SSR page inherits the active theme's header, footer, and chrome.

---

## 3. Config Schema (`entries.configSchema`) & Migrations (`entries.migrations`)

- **`entries.configSchema`**: Exports `PluginConfigField[]` (`string`, `textarea`, `secret`, `number`, `boolean`, `select`, `multiselect`, `stringArray`, `url`, `color`, `group`). **Admin → Modules → Configure** auto-generates the settings dialog, masks `secret` fields, and bumps `cacheEpoch` on save.
- **`entries.migrations`**: Directory of `.sql` migrations. Owned tables remain intact when disabled and are cleanly dropped during **Purge**.
