# Architecture

Rin runs on Cloudflare Workers and D1. A minimal edge kernel handles platform primitives while posts, comments, search, media, notifications, and themes are all mounted as plugins. For a user-facing product overview, see [Core Features](./features.md).

## Layered Architecture (Acyclic DAG)

The codebase is organized as a strict downward Acyclic DAG across six layers:

| Layer | Packages & Directories | Responsibilities |
| :---: | :--- | :--- |
| Layer 1 | `@openrin/contracts`, `jsx`, `i18n`, `markdown`, `db`, `ui` (Vue 3 / `./ssr` / `./dom`), `plugin-kernel` | Validation, Sync Micro-JSX, i18n, Markdown compilation & sanitization, DB helpers, UI primitives, plugin lifecycle & DI |
| Layer 2 | `@openrin/edge-core` | D1 isolation & KV ownership, storage, queues, caching, declarative Admin resources, and `<cf-live>` fragments (see [Edge Core](./edge-kernel.md)) |
| Layer 3 | `@openrin/core`, `theme-sdk`, `admin-runtime`, `admin-ui` (SDK); `@openrin/blog-core` (Rin) | Domain-agnostic core runtime & SDKs, plus blog D1 fast-readers, FTS/tag helpers, and table type augmentations |
| Layer 4 | `@openrin/theme-classic`, `@openrin/server` | Default classic theme and empty-shell API runtime (themes never import D1 / `cloudflare:workers`) |
| Layer 5 | 7 SDK platform plugins + 14 built-in blog plugins + standalone official/community plugins | Listed below; bundled statically via `rin.plugin.json` (`manifestVersion: 2`) and `RIN_PLUGINS` |
| Layer 6 | `@openrin/web-host`, `@openrin/admin-app` | Driven by `rin.config.ts` & `@openrin/cli` into `.rin/generated/*`: edge `fetch`/`scheduled`/`queue`/`email` entrypoints and `/admin/` dynamic SPA |

- **7 Platform Core Plugins (`openRin/sdk`)**: `admin-console`, `auth`, `renderer-jsx`, `themes`, `notifications`, `modules`, `mcp`.
- **Standalone Official Plugins (opt-in via `RIN_PLUGINS`)**: `openRin/plugin-oauth-oidc`, `openRin/plugin-turnstile`, `openRin/plugin-db-migrator`, etc.
- **14 Built-in Blog Plugins (`openRin/Rin` `plugins/*`)**: `entries`, `media`, `tags`, `categories`, `revisions`, `comments`, `search`, `moments`, `friends`, `analytics`, `analytics-insights`, `ai-summary`, `importer`, `r2-mirror` (`entries` owns `/v1/entries` and blog SSR routes).
- **5 Locked Core Plugins**: `admin-console`, `auth`, `entries`, `renderer-jsx`, `modules`.

```mermaid
flowchart TB
    L1["Layer 1: Foundation (@openrin/contracts, jsx, i18n, markdown, db, ui, plugin-kernel)"]
    L2["Layer 2: Edge Kernel (@openrin/edge-core)"]
    L3["Layer 3: Core & SDKs (@openrin/core, theme-sdk, admin-runtime, admin-ui, blog-core)"]
    L4["Layer 4: Themes & Server Shell (@openrin/theme-classic, @openrin/server)"]
    L5["Layer 5: Plugins (7 SDK Platform + 14 Built-in Blog + Community/Official Plugins)"]
    L6["Layer 6: Runtime Hosts (@openrin/web-host, @openrin/admin-app)"]
    L1 --> L2 --> L3 --> L4 --> L5 --> L6
```

### Repository & Publishing Boundaries

| Repository | Role | Published Packages & Channels |
| :--- | :--- | :--- |
| [`openRin/sdk`](https://github.com/openRin/sdk) | Domain-agnostic SDK & CLI | 25 shared packages (foundation, edge kernel, core/theme/admin runtimes, server shell, 9 platform plugins, `web-host`, `admin-app`, `cli`), pinned by exact version |
| [`openRin/Rin`](https://github.com/openRin/Rin) | Blog domain & preset | `@openrin/blog-core`, `@openrin/blog-admin`, `@openrin/theme-classic`, 14 blog plugin packages, and `@openrin/preset-blog` (2 primary npm channels: `release`/`latest`, `nightly`, with `rc`/`alpha` as monotonically synced compat aliases; `dev` is source-only on `main`) |
| [`openRin/rin-template`](https://github.com/openRin/rin-template) | Sole official user install repo | Single `@openrin/preset-blog` dependency driven by `RIN_VERSION` |

Community themes (such as [Shiue](https://github.com/openRin/theme-shiue)) and standalone official plugins (such as [`openRin/plugin-db-migrator`](https://github.com/openRin/plugin-db-migrator)) live in independent repositories and are bundled at build time via `RIN_PLUGINS`.

## Request Lifecycle

1. Static bundles (`/assets/*`, `/fonts/*`) and Admin static files (`/admin/*`) are served directly by Cloudflare's free Workers Static Assets (`ASSETS`) with `immutable` caching (0 Worker requests, 0 duplicated files in R2); SPA fallback routes hit the Worker to inject the live site favicon.
2. Public pages (HTML, feeds, `sitemap.xml`) hit edge cache or [Static Page Cache](./r2-mirror.md) (R2 + CDN).
3. Small dynamic regions (like view counts) load lazily via `/_live/boot.js`, `/_live/batch`, and `/_live/f`; reading pages without interactive widgets ship zero module JS.
4. `/api/*`, `/api/mcp`, and Admin actions route to server plugins; cache misses load the renderer and active theme on demand for SSR.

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

## Database, Queue, and Workers-Native APIs

Rin targets Cloudflare's Free Tier with only **`DB` (D1)** and **`TASK_QUEUE` (Queue, `max_batch_size: 1`)** required. Production code bans `waitUntil`—every heavy operation runs in Queue invocations with a fresh 10ms CPU budget, guaranteeing identical behavior across Admin, CLI, and MCP clients.

### `TASK_QUEUE` Job Types

- Markdown compilation and native `HTMLRewriter` sanitization
- AI summaries and batch multilingual translation
- Bulk media URL rewriting (`media:rewrite-urls`)
- Incremental static page sync and chunked rebuilds (`mirror:render-batch` → `mirror:finalize`; site-wide changes write `_rin_mirror_dirty.json` for one-click refresh)
- Unified notification delivery (Webhook / Resend / Cloudflare Email Sending) and edge cache invalidation

### Workers-Native Primitives & Handlers

- **Security & hashing**: `sanitizeRenderedHtml` (native `HTMLRewriter`), `node:crypto` `scrypt` (`N=1024, r=8, p=1`), and `timingSafeEqual`
- **Compression & storage**: `.zip` archives via native `CompressionStream("deflate-raw")`, signed R2/S3 uploads (`presign` → `PUT` → `complete`)
- **Inbound email hook**: `email()` Worker handler (`EmailService` + `API_EMAIL_PLUGIN_IDS` AOT dispatch) powering plugins such as `openRin/plugin-mailbox`
- **Read-after-write consistency**: With D1 read replication enabled, writes attach a short session bookmark (`rin_d1_bm`) so immediate refreshes always read fresh state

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

### Optional Bindings & Fallbacks

| Optional Binding | Unlocked Capability | Fallback When Unbound |
| :--- | :--- | :--- |
| `SITE_BUCKET` (R2) | Static Page Cache (CDN-served HTML) | Worker + Cache API edge caching |
| `MEDIA_BUCKET` (R2) | Managed media & presigned PUT | S3-compatible object storage |
| `AI` (Workers AI) | Free edge AI summaries & translation | OpenAI-compatible external API |
| `IMAGES` (Cloudflare Images) | Server-side resizing & avatar compression | Browser Canvas compression for friend avatars |
| `RATE_LIMITER` / `ANALYTICS_ENGINE` | Edge rate limiting & extended metrics | Bounded in-memory / D1 tracking without breaking core features |

## Related Docs

- [Core Features](./features.md)
- [Edge Core](./edge-kernel.md)
- [Static Page Cache](./r2-mirror.md)
- [Architecture & Manifest](./plugins/overview.md)
