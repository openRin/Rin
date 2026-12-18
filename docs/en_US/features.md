# Core Features

Rin is an edge-first, modular blogging platform built for Cloudflare Workers, D1, and Queues—combining zero-cold-start edge delivery, Free Tier efficiency, and a clean plugin architecture.

## 1. Blazing Fast on the Edge

- **R2 Write-Through Mirror**: When `SITE_BUCKET` is enabled, public pages (posts, archives, RSS/Atom/JSON feeds, and `/sitemap.xml`) are pre-rendered as static files in R2 and served directly through Cloudflare CDN with **0 Worker requests** on static reads. See [R2 Write-Through Mirror](./r2-mirror.md).
- **Configurable R2 Cache-Control Policy (`r2.cache`)**: Customize `R2CacheConfig` (`r2.cache`) independently for HTML (default `no-cache` with `ETag` / `304` revalidation), feeds (default `public, max-age=300, s-maxage=600`), and media or hashed static assets (`public, max-age=31536000, immutable`).
- **Zero-JS Reading Pages & Lazy Hydration**: Reading pages without interactive widgets ship zero module scripts. When a post contains code, math, or diagrams, the lightweight enhancer lazily loads Shiki (`prose-shiki.ts`), KaTeX (`prose-katex.ts`, woff2-only), or Mermaid (`prose-mermaid.ts`) on demand.
- **`<cf-live>` Partial Fragments & Zero-Vue Islands**: Dynamic page fragments such as view counters load on demand via `/_live/boot.js`, `/_live/batch`, and `/_live/f`, while interactive islands (`plugins/*/src/island*.ts`) run as zero-Vue vanilla TypeScript without turning the page into an SPA.
- **Single-Batch D1 Queries & Read Replicas**: During SSR, `extendPageBatch` combines core and plugin queries into a single D1 batch round-trip. When D1 read replication is enabled, writes attach a short-lived session bookmark cookie (`rin_d1_bm`) so newly saved edits appear immediately on refresh.

```mermaid
flowchart TD
    Req["Visitor Request (GET)"] --> MirrorCheck{"R2 Mirror Enabled?"}
    MirrorCheck -->|Yes| CDN["Cloudflare CDN + SITE_BUCKET"]
    CDN -->|Static Hit| StaticResp["Serve Static HTML / Feed (0 Worker Requests)"]
    MirrorCheck -->|No| Worker["@openrin/web-host Worker Entrypoint"]
    Worker -->|Static Assets /assets/* /fonts/*| Assets["ASSETS Binding (immutable)"]
    Worker -->|Public Page| EdgeCache{"Edge Cache API Hit & Valid Epoch?"}
    EdgeCache -->|HIT| CacheResp["Return Edge Cache (ETag / 304)"]
    EdgeCache -->|MISS or rin_d1_bm Cookie| D1Batch["D1 Single-Batch Query (extendPageBatch) + SSR"]
    D1Batch --> StoreCache["Store in Edge Cache & Return"]
```

## 2. Ultra-Lightweight & 100% Free Tier Native

- **Purpose-Built Micro-Frameworks**: No heavy third-party runtimes—Rin ships with Sync Micro-JSX, Micro-Fetch Router (`@openrin/contracts/router`), Micro-DB (`@openrin/db`), Micro-Validator (`@openrin/contracts` `v` / `validateJson`), and zero-dependency `@openrin/ui` + pure `.less` stylesheets.
- **Tiny Worker Bundle**: The compiled Worker bundle is roughly **320 KiB gzip** (well below the `< 2.5 MiB` CI enforcement cap), keeping cold starts minimal.
- **Workers-Native Platform APIs**: HTML and SVG sanitization uses native `HTMLRewriter` (`sanitizeRenderedHtml` in `@openrin/markdown/edge`), `.zip` backups use native `CompressionStream("deflate-raw")`, password hashing uses `node:crypto` `scrypt` and `timingSafeEqual`, and media uploads support signed R2/S3 `PUT` URLs (`presign` -> `PUT` -> `complete`).
- **Mandatory `TASK_QUEUE` (Zero `waitUntil`)**: Only a D1 database (`DB`) and a Cloudflare Queue (`TASK_QUEUE`, `max_batch_size: 1`) are required. Every heavy task—Markdown compilation, AI summaries & batch translation, chunked mirror rebuilds, and webhook delivery—runs in Queue invocations with a fresh 10ms CPU budget, guaranteeing identical behavior across the Admin browser, CLI, and MCP clients.
- **Auto-Detected Optional Bindings**: Binding `MEDIA_BUCKET` (R2), `AI` (Workers AI), `IMAGES`, `RATE_LIMITER`, or `ANALYTICS_ENGINE` in the Cloudflare Dashboard automatically unlocks the corresponding capabilities at runtime, with clean fallbacks when absent.

```mermaid
flowchart LR
    Mut["Write Action (Admin / CLI / MCP)"] --> D1Write["Write D1 & Bump cache.epoch"]
    D1Write --> Enqueue["Enqueue to TASK_QUEUE (max_batch_size: 1)"]
    Enqueue --> Consumer["Worker Queue Consumer (Fresh 10ms CPU Budget)"]
    Consumer --> Compile["Markdown Compile + HTMLRewriter Sanitize"]
    Consumer --> MirrorTask["Chunked R2 Mirror (mirror:render-batch -> mirror:finalize)"]
    Consumer --> AITask["AI Summary / Batch Translation / Webhooks"]
    Consumer --> Invalidate["Invalidate Edge Epoch & Isolate Caches"]
```

## 3. Radically Pluggable Empty-Shell Architecture

- **Pure Empty Shells**: `@openrin/web-host`, `@openrin/admin-app`, and `@openrin/server` contain no hardcoded blog business logic—Dashboard, Login, Setup, Settings, Modules, and all domain features are mounted as plugins.
- **21 Default Built-in Plugins + Standalone Official & Community Plugins**: 9 platform core plugins (`admin-console`, `auth`, `turnstile`, `oauth-github`, `renderer-jsx`, `themes`, `notifications`, `modules`, `mcp`) live in `openRin/sdk`, and 12 built-in blog plugins (`entries`, `media`, `tags`, `comments`, `search`, `moments`, `friends`, `analytics`, `analytics-insights`, `ai-summary`, `importer`, `r2-mirror`) live in `plugins/*`, alongside standalone official extensions like `openRin/plugin-db-migrator`, `openRin/theme-shiue`, `openRin/plugin-demo-mode`, and `openRin/plugin-mailbox`.
- **Identical Manifest, Isolation, Disable & Purge Semantics**: Built-in and community plugins/themes share the same `rin.plugin.json` (`manifestVersion: 2`) contract, table ownership registry, and isolated KV storage, supporting clean runtime **Disable** and full **Purge** (dropping tables, KV keys, and migration records). See [Plugin Architecture & Manifest](./plugins/overview.md).
- **Build-Time Pruning & One-Click GitHub App Install**: Select or prune plugins at build time via `RIN_BUILTIN_PLUGINS`, `RIN_PLUGINS`, and `RIN_FORCE_PLUGINS`, or install and deploy extensions from Admin via GitHub App configuration (`plugins.github_app`).

```mermaid
flowchart TB
    L1["Layer 1: Foundation (@openrin/contracts, i18n, markdown, db, ui, plugin-kernel)"]
    L2["Layer 2: Edge Kernel (@openrin/edge-core: drivers, static, live, resources, worker)"]
    L3["Layer 3: Core & SDKs (@openrin/core, theme-sdk, admin-sdk)"]
    L4["Layer 4: Themes & Server Shell (@openrin/theme-classic, @openrin/server)"]
    L5["Layer 5: Plugins (9 SDK Platform + 12 Built-in Blog + Community/Official Plugins)"]
    L6["Layer 6: Runtime Hosts (@openrin/web-host, @openrin/admin-app)"]
    L1 --> L2 --> L3 --> L4 --> L5 --> L6
```

## 4. Modern Content, Multilingual & Agent-Ready Ecosystem

- **Native 4-Locale i18n**: Built-in support for `zh-CN`, `zh-TW`, `en`, and `ja`, including localized URL routing, per-locale feeds, and AI-assisted translation.
- **Unified Media Picker & Interactive Cropper**: Admin includes a unified media library picker and interactive cropper (`RinAvatarUpload`), with multi-variant image storage and sanitized SVG handling.
- **Standard Feeds, Sitemap & `.zip` Backups**: Out-of-the-box RSS (`/rss.xml`), Atom (`/atom.xml`), JSON Feed (`/feed.json`), `/sitemap.xml`, and native `CompressionStream` `.zip` export/import backups.
- **Built-in Streamable HTTP MCP & Scoped API Tokens**: Exposes a Model Context Protocol endpoint at `/api/mcp` (Streamable HTTP / JSON-RPC 2.0) where plugins register tools via `mcp.registerTool` / `mcp.registerApiTool`, paired with scoped API tokens for AI agents and CLI workflows.

## Next Steps

- [Architecture](./architecture.md): Explore the layered workspace and request lifecycle.
- [Edge Kernel (`@openrin/edge-core`)](./edge-kernel.md): Learn about D1 isolation, `<cf-live>`, and declarative Admin resources.
- [R2 Write-Through Mirror](./r2-mirror.md): Configure static mirroring and dual-bucket isolation.
- [Plugin Architecture & Manifest](./plugins/overview.md): Build custom plugins and themes.
