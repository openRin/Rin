# Edge Core (`@openrin/edge-core`)

`@openrin/edge-core` is Rin's underlying runtime layer. It handles Cloudflare platform primitives and contains no blog-specific logic.

Rin's built-in plugins (auth, entries, media, the JSX renderer, and all feature plugins) run on top of it. You can also use it on its own to build small edge apps such as a guestbook, status page, or docs site.

## What It Provides

`@openrin/edge-core` wraps common Cloudflare capabilities behind a clean plugin-friendly API:

- Database and isolated plugin storage (`@openrin/edge-core/drivers`): D1 queries with read-after-write bookmarks, per-plugin KV storage, and table ownership tracking so purging a plugin cleans up its tables, KV keys, and migration history.
- Live page fragments (`@openrin/edge-core/live`): Lets static HTML include `<cf-live>` tags that refresh small dynamic regions (on load, visibility, idle, or interaction) or hydrate an interactive script on demand.
- Declarative admin resources (`@openrin/edge-core/resources`): Calling `resources.register(pluginId, spec)` on the server automatically exposes `/api/v1/admin/resources/*` endpoints and generates the matching list, filter, and form UI in the Admin console.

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
