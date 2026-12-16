# Edge Core Micro-Kernel (`@openrin/edge-core`)

`@openrin/edge-core` is Rin's zero-business-logic Cloudflare runtime layer. It handles infrastructure only—no blog, entry, media, auth, or JSX concepts live here.

Rin's foundation plugins (`auth`, `entries`, `media`, `renderer-jsx`) and all 10 feature plugins run on top of it, and you can also use it to build standalone Workers like guestbooks or status pages.

---

## 5 Core Drivers (`@openrin/edge-core/drivers`)

| Driver | Responsibility | Free-Tier Fallback |
| :--- | :--- | :--- |
| **`EdgeD1Driver`** | Read Replication bookmarks, `plugin_kv`, `plugin_tables` ownership, equal `purgePlugin` | D1 required (Free Tier supported) |
| **`EdgeBlobDriver`** | Unified R2 object read/write | Sets `available = false` when unbound |
| **`EdgeTasksDriver`** | Queues & Cron jobs; auto-`ack()`s stale tasks from disabled plugins | Degrades cleanly to `waitUntil` |
| **`EdgeAssetsDriver`** | `env.ASSETS` wrapper with `immutable` / `no-cache` headers | Returns `404` when unbound |
| **`StaticEngineService`** | Default static caching, tag invalidation, optional R2 mirror | Uses global `epoch` invalidation without R2 |

> [!NOTE]
> The kernel owns only 7 generic tables: `site_settings`, `d1_migrations`, `plugin_kv`, `plugin_tables`, `static_pages`, `static_tag_index`, and `static_revalidation_queue`.

---

## Static Engine + Dual-Mode `<cf-live>`

- **Static Engine (`@openrin/edge-core/static`)**
  - **0-SQL Reads**: PoP cache hits return immediately without touching D1.
  - **Storm-Proof Writes**: Coalesces repeated invalidations per path, skips R2 writes if the content ETag didn't change, and escalates to a global `epoch` bump when >200 paths are affected.
- **Dual-Mode `<cf-live>` (`@openrin/edge-core/live`)**
  - Powered by a ~1KB script at `/_live/boot.js` with `load`, `visible`, `idle`, and `interaction` triggers.
  - **Mode A (Zero Client JS)**: 16ms micro-batched requests to `/_live/batch` or cacheable `/_live/f`, with mandatory HTML sanitization.
  - **Mode B (Client Islands)**: Lazy-loads ES modules (`island="<plugin>/<entry>"`) only when triggered; call `window.__cfLive.refresh(name)` to refresh Mode A fragments.

---

## Declarative Admin: `resources.register`

Skip writing repetitive Vue tables and CRUD endpoints—call `resources.register(pluginId, spec)` on the server:

- Exposes `/api/v1/admin/resources/*` (list, search, filter, sort, create, update, delete, and batch actions).
- Admin SPA renders `/resources/:pluginId/:resourceId` automatically via `ResourcePage.vue` and cleans up sidebar items on disable.
- Enforces `isTableOwnedBy(pluginId, table)`, sensitive-table denylists, column allowlists, and `?` parameter binding.

---

## 30-Line Standalone App (Non-Blog Example)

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
