# Architecture

Rin is a monorepo with strict downward dependencies. UI primitives stay pure, themes never talk to the database, and the Edge Worker stays tiny for fast cold starts.

---

## Workspace Map

```text
packages/
  contracts      Shared DTOs, routes, feature/plugin schemas, Micro-Validator (`v`), Micro-Fetch `Router`
  i18n           Typed UI dictionaries (zh-CN, zh-TW, en, ja) and locale routing helpers
  markdown       Browser & edge renderer (Callouts, Shiki, KaTeX, Mermaid) + Edge HTML/SVG sanitizer
  db             Typed Micro-DB over pure D1 SQL (`sql`, `findOne`, `findMany`, etc.), plugin storage, and SQL migrations
  ui             Vue 3 UI primitives, Pure Less design tokens, Toast, Dialog, Turnstile
  plugin-kernel  Workers-native Cordis-style plugin micro-kernel (`Kernel`, `Fiber`, `Service`, `inject`, LIFO `Dispose`)
  edge-core      Zero-business-logic Cloudflare empty-shell kernel (5 drivers, Static Engine, `<cf-live>`, `ResourceRuntime`)

  core           RBAC rules, site settings store, D1 read sessions, Edge batch reader, HyperLogLog, webhooks
  theme-sdk      Sync Micro-JSX SSR runtime (`@openrin/theme-sdk/jsx-runtime`), layout primitives, ViewModels, `defineTheme`

  theme-classic  Built-in Rin Classic theme (3-track centered navbar, cover image toggles, rounded cards)
  server         Mounts foundation plugins (`auth`, `entries`, `media`) + 10 feature plugins on `@openrin/plugin-kernel` + `@openrin/edge-core`

apps/
  admin          Vue 3 + Vite 8 Admin SPA (embedded at `/admin/`)
  web            Cloudflare Worker entrypoint, Sync Micro-JSX SSR engine, zero-Vue vanilla TS Islands

scripts/
  fetch-plugins.ts  Build-time GitHub/local plugin fetcher & code generator (`RIN_PLUGINS`)
  assemble-admin.ts Assembles built Admin SPA assets into `apps/web/dist/client/admin`
  cf-bindings.ts    Preserves Dashboard-bound Cloudflare bindings across Wrangler deploys
  deploy-cf.ts      Unified Cloudflare Worker + D1 deployment helper
  sync-r2-mirror.ts Syncs static assets to `SITE_BUCKET` and configures Free-Plan Zone Transform/Cache Rules
  sdk.ts            Builds, packs, verifies, and publishes `@openrin/*` npm SDK packages
```

*(Community themes such as [Shiue](https://github.com/openRin/theme-shiue) live in independent repositories and are bundled at build time via `RIN_PLUGINS`.)*

---

## Request Flow

1. **Worker Shell (`apps/web/src/worker.ts`)** uses **Asset-First** static delivery (no `run_worker_first: true`) and routes dynamic requests declaratively (`apps/web/src/lib/router.ts`):
   - `/assets/*`, `/fonts/*`, `/admin/`, and `/admin/assets/*` serve directly from Cloudflare Workers Static Assets (**0 Worker requests**, free & unlimited) with `_headers` (`immutable` for hashed assets/fonts, `no-cache, must-revalidate` for `/admin/` HTML); missing Admin SPA deep links fall through to the Worker, and `apps/admin/src/router/index.ts` recovers cleanly from stale lazy-chunk errors.
   - When `site.favicon` is unset, SSR emits `<link rel="icon" href="data:," />` so browsers do not fire automatic `/favicon.ico` requests; direct `/favicon.ico`, `/favicon.png`, and `/apple-touch-icon.png` requests serve from `site.favicon` (or `404` when unset).
   - Public `GET`/`HEAD` HTML (`Cache-Control: public, max-age=60, stale-while-revalidate=600` for anonymous readers; `private, no-cache, must-revalidate` for `rin_d1_bm` author sessions) and RSS/Atom/JSON feeds + `/sitemap.xml` share the unified edge cache (`caches.default`) with canonical query normalization (`normalizeCacheUrl` stripping `?utm_*`/`?fbclid=*`), O(1) `cache_epoch` invalidation, and `405` rejection on non-`GET`/`HEAD` requests. Clean pagination `/page/:num` is supported alongside `?page=N`.
   - `POST /api/v1/analytics/visit` and `GET /api/v1/analytics/stats/:entryId` lazy-load the lightweight `@openrin/server/analytics` handler, using 1-RTT `DB.batch()` + `waitUntil` atomic upsert. Client-side visit beacons (`apps/web/src/client/enhancer.ts` + `apps/web/src/lib/visit-beacon.ts`) are gated on `document.visibilityState === "visible"` and deduplicated for 10 minutes in `sessionStorage`.
   - `/_live/boot.js`, `POST /_live/batch`, and `GET /_live/f` lazy-load `@openrin/edge-core/live` to power dual-mode `<cf-live>` server fragments and client islands.
   - `/api/v1/admin/resources/*` is powered by `@openrin/edge-core/resources` for zero-boilerplate declarative plugin CRUD; other `/api/*` requests dispatch through `ServerPluginHost` (`auth`, `entries`, `media`, and all 10 feature plugins), while SSR misses lazy-load `renderer-jsx` and the active theme.
   - Pages with no interactive islands or prose enhancements emit **0 `<script type="module">` tags**.
2. **D1 Sessions API & Read Replication (`@openrin/core` + `@openrin/server`)**:
   - Read queries open D1 Sessions (`withSession("first-unconstrained")`) so Cloudflare routes reads to the nearest D1 read replica.
   - Mutating API requests capture and propagate the D1 bookmark via the `rin_d1_bm` `HttpOnly` cookie and `X-D1-Bookmark` header for read-your-writes consistency.
   - `Server-Timing` reports detailed per-step timing (`d1`, `replica/primary`, region, SQL duration, auth, handler).
3. **D1 Fast Reader (`@openrin/core/fast-reader`)** batches page queries into a single round trip per SSR render and falls back to the base (`sort_order = 0`) translation when a requested locale is unavailable.
4. **Cache Invalidation** bumps `cache_epoch` whenever entries, comments, friends, modules, user profiles, media variants, or theme settings change.

---

## Dynamic Cloudflare Bindings, Media Variants & `/blob/*` Proxy

- **Auto-Detected Bindings (`packages/server/src/cf-bindings.ts`)**: Automatically detects optional Cloudflare Dashboard bindings without code changes or rebuilds: **R2** (`MEDIA_BUCKET` / any non-mirror R2 binding), **Workers AI** (`AI`), **Queues** (`TASK_QUEUE`), **Images** (`IMAGES`), **Rate Limiter** (`RATE_LIMITER`), and **Analytics Engine** (`ANALYTICS_ENGINE`).
- **Deploy-Safe Binding Preservation (`scripts/cf-bindings.ts`)**: Before deploying, `deploy-cf.ts` reads existing remote Worker bindings and preserves Dashboard-added bindings alongside `DB` and `ASSETS`.
- **S3-Compatible Storage**: Supports both Virtual-Hosted and Path-Style URLs (`s3ForcePathStyle`), optional folder prefix (`s3Folder`), and custom public domain (`s3AccessHost`).
- **Responsive Media Variants (`media_variants`)**: Generates `sm` (`320w`), `md` (`768w`), and `lg` (`1440w`) WebP thumbnails while preserving originals. SSR fast-readers and Admin Markdown preview automatically rewrite article prose, covers, moments, and avatars to prefer derived variants (`data-rin-original-src` keeps Lightbox zoom pointing at the original).
- **Unified `/blob/*` Proxy & Safe R2 Media Metadata**: Serves R2 objects and private S3 objects (when `s3AccessHost` is omitted) with hardened headers (`X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`), magic-byte MIME sniffing for legacy `application/octet-stream` raster images, cascading `?w=` variant fallback (`lg -> md -> sm`), and `Content-Disposition: attachment` for active MIME types like SVG/HTML. Media uploads via `putStorageObject` also write `buildSafeR2MediaHttpMetadata` (`application/octet-stream` + `attachment` for HTML/XML, `attachment` for SVG, `inline` + `immutable` for raster images).
- **Optional Dual-R2 Write-Through Mirror (`SITE_BUCKET` + Worker `/api/*`-only)**: Strictly isolated from `MEDIA_BUCKET` across runtime (`resolveMirrorBucket`), deploy (`assertDistinctMirrorBucket`), media uploads, and Admin settings (`s3AccessHost` same-origin rejection). Incremental write-through sync (`apps/web/src/lib/r2-mirror.ts`) updates affected HTML/feeds/sitemap in ~20ms and deletes removed, renamed, or unpublished keys via `_rin_mirror_manifest.json` (manual full rebuild via `POST /api/v1/admin/mirror/sync`, optional edge purge via `CF_ZONE_ID` + `CF_API_TOKEN`).

---

## Build-Time Community Plugins (`RIN_PLUGINS`)

- Manage plugin repositories directly from **Admin → Modules** via the built-in **GitHub App Plugin Manager** (one-click App manifest creation, repository installation, and `workflow_dispatch` deployment) or set `RIN_PLUGINS` manually.
- During `bun run build` (or `bun run plugins:sync`), `scripts/fetch-plugins.ts` reads `RIN_PLUGINS`, downloads GitHub tarballs (`codeload.github.com`) or local paths, validates `rin-plugin.json`, and generates `apps/web/src/generated/plugins.ts` + `plugin-styles.json`.
- When `RIN_PLUGINS` is unset, deterministic empty stubs are emitted so default builds incur **zero network calls and zero runtime overhead**.
- Community themes register into `THEME_METADATA_LIST` and `loadActiveTheme()`; community feature modules register into **Admin → Modules**, mount Micro-Fetch `Router` routes under `/api/v1/plugins/<id>` guarded by `requireFeature`, and optionally inject nav items, stylesheets, or `headHtml`/`bodyEndHtml`.
- Independent plugin repositories develop against the published `@openrin/*` npm packages (`@openrin/theme-sdk`, `@openrin/contracts`, `@openrin/i18n`, `@openrin/ui`).

---

## Content, Render Versioning, Auth & Security

- **Pre-Render & Versioned Cache**: Rich Markdown (GitHub-style Callouts, Shiki & edge syntax highlighting, KaTeX, Mermaid SVG) compiles cleanly and passes through `sanitizeRenderedHtml` before saving. `RENDER_VERSION` tracks the rendering engine version on each translation so Admin automatically detects outdated caches and prompts for one-click re-rendering.
- **3-Role RBAC & Profile**: `admin`, `author`, and `member`, backed by PBKDF2-SHA256 passwords and HMAC-SHA256 session tokens or Personal Access Tokens (`rin_pat_...`). Logged-in users can update their display name, email, avatar, and password via `PATCH /api/v1/auth/profile`.
- **AI & Analytics**: Supports one-click batch AI translation (Queue-backed with `waitUntil` fallback, Workers AI fallback when no external key is set) and `analytics-insights` time-series charts with tiered auto-compaction.
- **Spam Protection**: Optional **Cloudflare Turnstile** verification protects public comment submissions (`POST /api/v1/comments`) and friend link applications (`POST /api/v1/friends/apply`), while authenticated administrators bypass it.
- **Backup & Import (`rin-export-v1`)**: Full `.zip` backup export and selective import (entries, translations with `sort_order`, media assets, aliases, moments, comments, friends) via `GET/POST /api/v1/admin/import/*`.
