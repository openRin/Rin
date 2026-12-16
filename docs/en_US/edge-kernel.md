# v3 Edge Core Micro-Kernel (`@openrin/edge-core`)

Rin v3 separates the **Cloudflare Edge Infrastructure Kernel (`@openrin/edge-core`)** from blog domain logic:

- **Zero Domain Coupling**: `@openrin/edge-core` depends only on `@openrin/plugin-kernel` and `@openrin/contracts`. It has zero knowledge of Blog, Entries, Media, Auth, Admin UI, JSX, or Markdown.
- **100% Equal Plugin Model**: `auth`, `entries`, `media`, `renderer-jsx`, and all 10 feature plugins (`tags`, `comments`, `search`, `moments`, `friends`, `analytics`, `analytics-insights`, `ai-summary`, `importer`, `mcp`) run on the exact same `Kernel` / `PluginReconciler` / `Fiber` lifecycle.
- **Non-Blog Preset Ready**: Standalone Workers (guestbooks, doc sites, status pages) can be built directly on `createEdgeApp` + `createEdgeWorker`.

---

## 1. Cloudflare 5 Technical Drivers (`@openrin/edge-core/drivers`)

| Driver | Class | Capabilities |
| :--- | :--- | :--- |
| **D1 Driver** | `EdgeD1Driver` | Read Replication session bookmarks (`cf_d1_bookmark` / `withSession`), isolated `plugin_kv`, `plugin_tables` ownership registry, and equal `purgePlugin` cleanup. |
| **Blob Driver** | `EdgeBlobDriver` | Optional `R2Bucket` abstraction (`available = false` graceful fallback on Free Tier). |
| **Tasks Driver** | `EdgeTasksDriver` | Dispatches to Cloudflare `Queue` when bound or degrades to `waitUntil` + Cron Triggers; auto-`ack()`s dead tasks for disabled/uninstalled plugins. |
| **Assets Driver** | `EdgeAssetsDriver` | Thin `env.ASSETS` wrapper with `immutable` hashed asset headers and `no-cache` HTML headers. |
| **Static Engine** | `StaticEngineService` | Default static caching + tag-based invalidation + optional R2 incremental mirror. |

`CORE_KERNEL_TABLES` is restricted to 7 infrastructure tables: `site_settings`, `d1_migrations`, `plugin_kv`, `plugin_tables`, `static_pages`, `static_tag_index`, and `static_revalidation_queue`.

---

## 2. Tag-Based Static Engine (`@openrin/edge-core/static`)

- **0-SQL Read Path**: PoP Edge Cache hits resolve via `Promise.all([cache.match(pageKey), cache.match(epochKey)])` with zero D1 queries.
- **D1 Index Schema (`0007_edge_static_engine.sql`)**:
  - `static_pages`: tracks `etag`, `tags_hash`, `render_epoch`, and `r2_key` per canonical path.
  - `static_tag_index`: `tag <-> path` reverse index populated automatically via `ctx.depend(tag)` during render.
  - `static_revalidation_queue`: coalesces write storms by `path` (`ON CONFLICT(path) DO UPDATE SET target_epoch = MAX(...)`).
- **Concurrency & Storm Protection**:
  - **ETag Equality Skip**: skips R2 writes and CDN purges when rendered content fingerprint is unchanged.
  - **Version Fencing**: re-queues automatically if `target_epoch` advances while a re-render is in flight.
  - **Global Tag Escalation**: if a tag affects more than the threshold (default `200` paths), bumps global `epoch` immediately and backfills R2 in the background.

---

## 3. Dual-Mode `<cf-live>` Protocol (`@openrin/edge-core/live`)

Handles dynamic or interactive regions inside static HTML shells via a ~1KB zero-dependency bootstrap served at `GET /_live/boot.js`:

- **Triggers (`trigger`)**: `load`, `visible` (`IntersectionObserver`), `idle` (`requestIdleCallback`), and `interaction`.
- **Mode A — Server Fragments (Zero Client JS)**:
  - Micro-batched over a **16ms window** to `POST /_live/batch` (`private, no-store`) or `GET /_live/f?b=<base64url>` (`public, s-maxage=<minMaxAge>` when all fragments set `cacheable: true`).
  - Mandatory `sanitizeHtml` filtering unless `trustedHtml: true`; disabled plugins return `status: "disabled"` cleanly.
- **Mode B — Client Islands**: Lazy-loads plugin ES modules (`island="<plugin>/<entry>"`) only when triggered; can call `window.__cfLive.refresh(name)` to refresh Mode A fragments.

---

## 4. Declarative Admin Resources (`@openrin/edge-core/resources`)

Plugins register CRUD consoles via `resources.register(pluginId, spec)` (`"d1-table"` or `"adapter"`) without writing Vue pages or boilerplate routes:

- Automatically exposes `GET /api/v1/admin/resources/manifest`, list (pagination/search/filter/sort), create, update, delete, and row/batch custom actions (`actions/:actionId` + automatic `invalidateTags`).
- Enforces `isTableOwnedBy(pluginId, table)`, sensitive table denylist, static column/filter/form allowlists, and `?` parameter binding.
- Admin SPA renders any registered resource via `ResourcePage.vue` (`/resources/:pluginId/:resourceId`) and removes sidebar items automatically when disabled.

---

## 5. Standalone Non-Blog Worker Example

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
