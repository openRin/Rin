# Edge Core

> [!NOTE]
> This page is intended for plugin and platform developers. For the full reference covering all 25 shared packages and the CLI, visit [SDK & Architecture Overview](/en/sdk/overview).

`@openrin/edge-core` is Rin's underlying runtime layer. It handles Cloudflare platform primitives and contains no blog-specific logic. Together with the rest of the shared foundation packages, it is published to npm from [`openRin/sdk`](https://github.com/openRin/sdk) and consumed at exact pinned versions.

Rin's built-in plugins (auth, entries, media, the JSX renderer, and all feature plugins) run on top of it. You can also use it on its own to build edge apps such as a guestbook, status page, or docs site.

## What It Provides

`@openrin/edge-core` wraps common Cloudflare capabilities behind a clean plugin-friendly API:

- **Database and isolated plugin storage** (`@openrin/edge-core/drivers`): D1 queries with read-after-write bookmarks, per-plugin KV storage, and table ownership tracking so purging a plugin cleans up its tables, KV keys, and migration history.
- **Live page fragments** (`@openrin/edge-core/live`): Lets static HTML include `<cf-live>` tags that refresh small dynamic regions (on load, visibility, idle, or interaction) or hydrate an interactive script on demand; SSR plugins register fragments directly via `ssr.addLiveFragment(...)`.
- **Declarative admin resources** (`@openrin/edge-core/resources`): Calling `resources.register(pluginId, spec)` on the server automatically exposes `/api/v1/admin/resources/*` endpoints and lets `AdminShell` auto-discover sidebar navigation and generate the matching list, filter, and form UI in the Admin console.
- **Generic SSR shell hooks** (`SsrPluginDefinition`): Supports route `priority`, semantic `mode`, declared `slots`, `prepare` enhancer hooks, and `rawResponse` for edge-cached non-HTML responses such as `/badge/:slug.svg`.

## One Foundation, Multiple Apps

`@openrin/web-host`, `@openrin/admin-app`, and `@openrin/server` are zero-business-logic empty shells: `/v1/entries`, `/`, `/archive`, entry detail pages, and the `site:stats` live fragment all live inside `plugins/entries`. That allows the exact same `@openrin/edge-core` foundation to power completely different edge products:

- **[`openRin/Rin`](https://github.com/openRin/Rin)**: Bundles **23 default built-in plugins** (9 platform core plugins from `openRin/sdk` + 14 built-in blog plugins) plus the `classic` theme for a full edge blogging platform.
- **[`openRin/stats`](https://github.com/openRin/stats)**: Reuses the exact same kernel, CLI, and platform plugins while mounting `monitors`, `incidents`, `status-page`, and `theme-status` to power standalone edge uptime monitoring and public status pages.

## Live Fragment Example

Here is a minimal `<cf-live>` fragment wired with `@openrin/edge-core/live` and `@openrin/plugin-kernel`:

```ts
import { definePlugin } from "@openrin/plugin-kernel";

const guestbook = definePlugin({
  id: "guestbook",
  inject: ["db", "live"],
  apply(ctx) {
    const db = ctx.require("db");
    const live = ctx.require("live");

    ctx.onDispose(
      live.fragment("gb:count", {
        cacheable: true,
        maxAge: 10,
        render: async () => `<span>${(await db.scalar("SELECT COUNT(*) FROM gb_notes")) ?? 0}</span>`,
      }),
    );
  },
});
```
