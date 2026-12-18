# Architecture

Rin runs on Cloudflare Workers and D1. A small runtime layer handles Cloudflare primitives, while posts, comments, search, media, and themes are all mounted as plugins on top of it. For a full capability overview, see [Core Features](./features.md).

## Repository Layout

The workspace is organized as a strict downward Acyclic DAG across six layers:

- **Layer 1 (Foundation packages)**: `@openrin/contracts`, `@openrin/jsx`, `@openrin/i18n`, `@openrin/markdown`, `@openrin/db`, `@openrin/ui` (Vue 3, `./ssr`, and `./dom`), and `@openrin/plugin-kernel` provide validation schemas, Sync Micro-JSX, translations, Markdown rendering and sanitization, database helpers, UI primitives, and plugin lifecycles with dependency injection.
- **Layer 2 (Edge kernel)**: `@openrin/edge-core` wraps Cloudflare D1, R2, background tasks, page caching, declarative Admin resources, and `<cf-live>` live fragments (see [Edge Kernel](./edge-kernel.md)).
- **Layer 3 (Core & SDKs)**: `@openrin/core`, `@openrin/theme-sdk`, `@openrin/admin-runtime`, and `@openrin/admin-ui` (from `openRin/sdk`) plus `@openrin/blog-core` (local blog fast-readers, FTS/tags, and `@openrin/db` table types).
- **Layer 4 (Themes & server shell)**: `@openrin/theme-classic` provides the default blog theme, and `@openrin/server` provides the empty-shell API runtime.
- **Layer 5 (Plugins layer)**: 9 platform core plugins from `openRin/sdk` (`admin-console`, `auth`, `turnstile`, `oauth-github`, `renderer-jsx`, `themes`, `notifications`, `modules`, `mcp`) and 12 built-in blog plugins in `plugins/*` (`entries`, `media`, `tags`, `comments`, `search`, `moments`, `friends`, `analytics`, `analytics-insights`, `ai-summary`, `importer`, `r2-mirror`; with `admin-console`, `auth`, `entries`, `renderer-jsx`, and `modules` locked, and `entries` owning `/v1/entries` plus blog SSR routes), bundled alongside standalone official and community plugins (such as `openRin/plugin-db-migrator`) via `RIN_PROFILE`, `RIN_BUILTIN_PLUGINS`, and `RIN_PLUGINS` (see [Architecture & Manifest](./plugins/overview.md)).
- **Layer 6 (Runtime hosts)**: Driven by `rin.config.ts` and `@openrin/cli`, generating `.rin/generated/*` to mount `@openrin/web-host` at the edge (`fetch`, `scheduled`, `queue`, and `email` handlers with `worker-hooks.ts` wiring static page cache, feeds, and sitemap hooks) and `@openrin/admin-app` (the dynamic Vue 3 Admin SPA under `/admin/`).

Community themes (such as [Shiue](https://github.com/openRin/theme-shiue)) and plugins live in their own repositories and are bundled in at build time via `RIN_PLUGINS`.

> **Standalone SDK Repository ([`openRin/sdk`](https://github.com/openRin/sdk)) & Publishable Blog Preset**: All 25 shared packages (foundation primitives, edge kernel, core/theme/admin runtimes, empty-shell server, 9 platform core plugins, `@openrin/web-host`, `@openrin/admin-app`, and `@openrin/cli`) are maintained and published from `openRin/sdk` and consumed at exact pinned npm versions. In parallel, `openRin/Rin` publishes all 15 blog domain packages (`@openrin/blog-core`, `@openrin/blog-admin`, `@openrin/theme-classic`, and 12 `@openrin/plugin-*` blog plugins) plus the all-in-one `@openrin/preset-blog` package across 4 npm release channels (`release`/`latest`, `rc`, `alpha`, `nightly`; `dev` is source-only on `main`), powering the sole official user template repository [`openRin/rin-template`](https://github.com/openRin/rin-template) with a single dependency and `RIN_VERSION`.

```mermaid
flowchart TB
    L1["Layer 1: Foundation (@openrin/contracts, jsx, i18n, markdown, db, ui, plugin-kernel)"]
    L2["Layer 2: Edge Kernel (@openrin/edge-core)"]
    L3["Layer 3: Core & SDKs (@openrin/core, theme-sdk, admin-runtime, admin-ui, blog-core)"]
    L4["Layer 4: Themes & Server Shell (@openrin/theme-classic, @openrin/server)"]
    L5["Layer 5: Plugins (9 SDK Platform + 12 Built-in Blog + Community/Official Plugins)"]
    L6["Layer 6: Runtime Hosts (@openrin/web-host, @openrin/admin-app)"]
    L1 --> L2 --> L3 --> L4 --> L5 --> L6
```

## How Requests Are Handled

1. Static bundles (`/assets/*`, `/fonts/*`) and Admin static assets (`/admin/*`) are served directly by Cloudflare's free Workers Static Assets (`ASSETS`) with `immutable` caching (0 Worker requests and 0 duplicated files in R2), while Admin SPA fallback routes hit the Worker to inject the live site favicon.
2. Public pages (post HTML, feeds, and `/sitemap.xml`) are served from the edge cache and automatically invalidated when content changes. If [Static Page Cache](./r2-mirror.md) is enabled (pre-rendering public pages as static HTML in Cloudflare R2), public reads go directly through CDN and R2 instead, and deploys automatically trigger a background refresh whenever client asset hashes change.
3. Small dynamic parts inside a static page (such as view counts) load on demand through `/_live/boot.js`, `/_live/batch`, and `/_live/f`.
4. `/api/*` and admin actions route to the server plugins; when a public page misses the cache, the server loads the renderer and active theme to build the HTML.

Reading pages without interactive widgets ship without module scripts.

```mermaid
flowchart TD
    Req["HTTP Request"] --> Route{"Worker Route Dispatch"}
    Route -->|"/assets/* /fonts/* /admin/"| Assets["ASSETS Static Delivery"]
    Route -->|"/api/mcp or /api/*"| Api["@openrin/server Plugin Routes"]
    Route -->|"/_live/*"| Live["@openrin/edge-core/live Fragments"]
    Route -->|"Public Pages / Feeds / Sitemap"| Mirror{"Static Page Cache Enabled?"}
    Mirror -->|Yes| R2Static["CDN + SITE_BUCKET Static Hit (0 Worker Requests)"]
    Mirror -->|No| EdgeCache{"Edge Cache API Hit & Valid Epoch?"}
    EdgeCache -->|HIT| Cached["Return Cached Response (ETag / 304)"]
    EdgeCache -->|MISS or rin_d1_bm| SSR["D1 Single-Batch (extendPageBatch) + Theme SSR"]
    SSR --> Store["Store in Cache API & Return"]
```

## Database, Queue, and Optional Bindings

Rin runs on Cloudflare's Free Tier with a D1 database (`DB`) and a Cloudflare Queue (`TASK_QUEUE`, `max_batch_size: 1`). Every heavy task—Markdown/HTML compilation (`HTMLRewriter` sanitization), AI summaries & batch translation, media URL rewrites (`media:rewrite-urls`), chunked static page cache rebuilds, native `CompressionStream` archive processing, and unified notifications (Webhook / Resend / Cloudflare Email Sending)—executes in Queue invocations with a fresh 10ms CPU budget (zero `waitUntil`), ensuring identical behavior across the Admin browser, CLI, and MCP clients. Site-wide mutations (theme switches, site settings, module toggles) mark the static cache dirty (`_rin_mirror_dirty.json`) for a single manual one-click refresh rather than triggering repeated full rebuilds. The Worker also exposes an `email()` handler (`EmailService` + `API_EMAIL_PLUGIN_IDS` AOT dispatch) for Cloudflare Email Routing plugins such as `openrin/plugin-mailbox`. Passwords use native `node:crypto` `scrypt`, and media uploads support signed R2/S3 `PUT` URLs (`presign` → `PUT` → `complete`).

```mermaid
flowchart LR
    Action["Write Mutation (Admin / CLI / MCP)"] --> DBWrite["Write D1 & Bump cache.epoch"]
    DBWrite --> Queue["TASK_QUEUE (max_batch_size: 1)"]
    Queue --> WorkerQ["Queue Consumer (Fresh 10ms CPU Budget)"]
    WorkerQ --> Md["Markdown Compile + HTMLRewriter Sanitize"]
    WorkerQ --> Mirror["Chunked Static Cache (mirror:render-batch -> mirror:finalize)"]
    WorkerQ --> AsyncJobs["AI Summary / Translation / Webhooks"]
    WorkerQ --> Purge["Invalidate Edge Epoch & Isolate Caches"]
```

When D1 read replication is enabled, reads go to the nearest replica while writes carry a short session bookmark (`rin_d1_bm`) so newly saved edits appear right away.

If you bind extra Cloudflare services in the Dashboard—such as R2 (`MEDIA_BUCKET`), Workers AI (`AI`), Images (`IMAGES`), Rate Limiter, or Analytics Engine—Rin detects and uses them automatically at runtime. When they are not bound, Rin falls back cleanly without breaking core features.

## Related Docs

- [Core Features](./features.md)
- [Edge Kernel (`@openrin/edge-core`)](./edge-kernel.md)
- [Static Page Cache](./r2-mirror.md)
- [Plugin Architecture & Manifest](./plugins/overview.md)
