# Edge Core (`@openrin/edge-core`)

`@openrin/edge-core` is Rin's underlying runtime layer. It handles Cloudflare platform primitives and contains no blog-specific logic.

Rin's built-in plugins (auth, entries, media, the JSX renderer, and all feature plugins) run on top of it. You can also use it on its own to build small edge apps such as a guestbook, status page, or docs site.

## What It Provides

`@openrin/edge-core` wraps common Cloudflare capabilities behind a clean plugin-friendly API:

- Database and isolated plugin storage (`@openrin/edge-core/drivers`): D1 queries with read-after-write bookmarks, per-plugin KV storage, and table ownership tracking so purging a plugin cleans up its tables, KV keys, and migration history.
- Object storage and background tasks: Unified wrappers for R2 and async tasks. If R2 is not bound, storage calls safely report unavailable; if Queues are not bound, tasks fall back to `waitUntil`.
- Static page caching (`@openrin/edge-core/static`): Caches rendered pages at the edge and invalidates them by tag when data changes, optionally syncing rendered pages to an R2 bucket.
- Live page fragments (`@openrin/edge-core/live`): Lets static HTML include `<cf-live>` tags that refresh small dynamic regions (on load, visibility, idle, or interaction) or hydrate an interactive script on demand.
- Declarative admin resources (`@openrin/edge-core/resources`): Calling `resources.register(pluginId, spec)` on the server automatically exposes `/api/v1/admin/resources/*` endpoints and generates the matching list, filter, and form UI in the Admin console.

## Standalone Example

Here is a minimal guestbook app built directly with `@openrin/edge-core` and `@openrin/plugin-kernel`:

```ts
import { definePlugin } from "@openrin/plugin-kernel";
import { createEdgeApp, createEdgeWorker } from "@openrin/edge-core/worker";

const guestbook = definePlugin({
  id: "guestbook",
  inject: ["db", "static", "live"],
  apply(ctx) {
    const db = ctx.require("db");
    const staticEngine = ctx.require("static");
    const live = ctx.require("live");

    ctx.onDispose(
      staticEngine.page({
        pluginId: "guestbook",
        path: "/guestbook",
        tags: () => ["gb:list"],
        render: async () => `<h1>Guestbook</h1><cf-live name="gb:count"></cf-live>`,
      }),
    );

    ctx.onDispose(
      live.fragment("gb:count", {
        cacheable: true,
        maxAge: 10,
        render: async () => `<span>${(await db.scalar("SELECT COUNT(*) FROM gb_notes")) ?? 0}</span>`,
      }),
    );
  },
});

export default createEdgeWorker(
  createEdgeApp({ plugins: [{ id: "guestbook", load: () => guestbook }] }),
);
```
