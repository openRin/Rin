# RFC: Rin v3 — Empty-Shell Cloudflare Edge Micro-Kernel (`@openrin/edge-core`)

## 1. Architectural Positioning

Rin v3 separates the **Cloudflare Edge Core Kernel** (`@openrin/edge-core`) from blog domain logic:

- **Zero Business Concepts in Kernel**: `@openrin/edge-core` depends only on `@openrin/plugin-kernel` and `@openrin/contracts`. It contains zero knowledge of Blog, Entries, Media, Auth, Admin UI, JSX, or Markdown.
- **100% Equal Plugin Model**: All domain modules—including `auth`, `entries`, `media`, `renderer-jsx`, and all 10 feature plugins (`tags`, `comments`, `search`, `moments`, `friends`, `analytics`, `analytics-insights`, `ai-summary`, `importer`, `mcp`)—run on the same `Kernel` / `PluginReconciler` / `Fiber` lifecycle.

---

## 2. Cloudflare 5 Technical Drivers (`@openrin/edge-core/drivers`)

1. **D1 Driver (`EdgeD1Driver`)**: Read Replication session bookmarks (`cf_d1_bookmark` / `withSession`), isolated `plugin_kv`, `plugin_tables` ownership registry, and equal `purgePlugin(pluginId)` cleanup. `CORE_KERNEL_TABLES` is restricted to `site_settings`, `d1_migrations`, `plugin_kv`, `plugin_tables`, `static_pages`, `static_tag_index`, and `static_revalidation_queue`.
2. **Blob Driver (`EdgeBlobDriver`)**: Optional `R2Bucket` abstraction (`available` flag for Free-Tier graceful fallback).
3. **Tasks Driver (`EdgeTasksDriver`)**: Dispatches to Cloudflare `Queue` when bound or degrades to `waitUntil` + Cron Triggers; automatically `ack()`s dead tasks for disabled/uninstalled plugins.
4. **Assets Driver (`EdgeAssetsDriver`)**: Thin `env.ASSETS` wrapper with immutable asset caching and `no-cache` HTML headers.
5. **Static / PoP Cache Driver (`StaticEngineService`)**: Tag-based invalidation and optional R2 incremental mirror.

---

## 3. Tag-Based Static Engine (`@openrin/edge-core/static`)

- **0-SQL Read Path**: PoP hits resolve via `Promise.all([cache.match(pageKey), cache.match(epochKey)])` with zero D1 queries.
- **D1 Index Schema (`0007_edge_static_engine.sql`)**:
  - `static_pages(path, plugin_id, content_type, etag, tags_hash, render_epoch, r2_key, updated_at)`
  - `static_tag_index(tag, path, plugin_id)`
  - `static_revalidation_queue(path, plugin_id, reason_tag, target_epoch, status, attempts, lease_until, updated_at)`
- **Concurrency & Storm Protection**:
  - Write coalescing via `ON CONFLICT(path) DO UPDATE SET target_epoch = MAX(...)`.
  - ETag equality skip avoids redundant R2 writes and CDN purges.
  - Version fencing re-queues if `target_epoch` advances during re-render.
  - Global tag escalation (`> 200` affected paths) bumps PoP epoch immediately instead of storming R2.

---

## 4. Dual-Mode `<cf-live>` Protocol (`@openrin/edge-core/live`)

- **Boot Script (`GET /_live/boot.js`)**: ~1KB zero-dependency custom-element scanner supporting `load`, `visible` (`IntersectionObserver`), `idle` (`requestIdleCallback`), and `interaction` triggers with a 16ms micro-batch window.
- **Mode A — Server Fragments**: `POST /_live/batch` (private, `no-store`) and `GET /_live/f?b=<base64url>` (public `s-maxage` when all fragments are `cacheable: true`). Mandatory HTML sanitization unless `trustedHtml: true`. Disabled plugin fragments return `status: "disabled"` cleanly.
- **Mode B — Client Islands**: Lazy ES module hydration via `island="<plugin>/<entry>"` and `props`.

---

## 5. Declarative Resource Runtime (`@openrin/edge-core/resources`)

Plugins register CRUD consoles with `resources.register(pluginId, spec)` (`"d1-table"` or `"adapter"`):

- Exposes `GET /manifest`, `GET /:pluginId/:resourceId`, `POST`, `PATCH`, `DELETE`, and `POST .../actions/:actionId`.
- Enforces `isTableOwnedBy(pluginId, table)`, sensitive table denylist, identifier regex `^[a-z_][a-z0-9_]*$`, static column/filter/form allowlists, `?` parameter binding, and automatic `invalidateTags`.
- Admin SPA renders any registered resource generically via `ResourcePage.vue` (`/resources/:pluginId/:resourceId`).
