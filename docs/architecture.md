# Architecture

Rin is a monorepo with strict downward dependencies. UI primitives stay pure, themes never talk to the database, and the Edge Worker stays tiny for fast cold starts.

---

## Workspace Map

```text
packages/
  contracts      Shared DTOs, routes, feature/plugin schemas, Valibot validators
  i18n           Typed UI dictionaries (zh-CN, zh-TW, en, ja) and route helpers
  markdown       Browser renderer (Shiki, KaTeX, Mermaid) + Edge HTML/SVG sanitizer
  db             Drizzle SQLite/D1 schema and SQL migrations
  ui             Vue 3 UI primitives, Pure Less design tokens, Toast, Dialog, Turnstile

  core           RBAC rules, site settings store, D1 read sessions, Edge batch reader, webhooks
  theme-sdk      Theme contract (`defineTheme`), ViewModels, Hono JSX helpers, settings resolver

  theme-classic  Rin Classic theme (3-track centered navbar & rounded cards)
  theme-shiue    Shiue Masonry theme (waterfall cards & crisp typography)
  server         Hono REST API, WebCrypto auth, dynamic R2/S3 proxy, Turnstile, .zip backup/import

apps/
  admin          Vue 3 + Vite 8 Admin SPA (embedded at `/admin/`)
  web            Cloudflare Worker entrypoint, Hono JSX SSR engine, minimal Vue 3 Islands

scripts/
  fetch-plugins.ts  Build-time GitHub/local plugin fetcher & code generator (`RIN_PLUGINS`)
  assemble-admin.ts Assembles built Admin SPA assets into `apps/web/dist/client/admin`
  deploy-cf.ts      Unified Cloudflare Worker + D1 deployment helper
```

---

## Request Flow

1. **Worker Shell (`apps/web/src/worker.ts`)** routes requests declaratively (`apps/web/src/lib/router.ts`) without booting heavy bundles until needed:
   - Static `/assets/*`, `/admin/assets/*`, and `/favicon.png` serve directly from `ASSETS` with immutable cache headers.
   - Public `GET` pages check Cloudflare PoP `caches.default` first (with stale-while-revalidate refresh).
   - `POST /api/v1/analytics/visit` and `GET /api/v1/analytics/stats/:entryId` lazy-load the lightweight `@openrin/server/analytics` Hono sub-app (zero Drizzle/Admin bundle), using 1-RTT `DB.batch()` + `waitUntil` atomic upsert.
   - Other `/api/*` calls lazy-load `@openrin/server`; SSR misses lazy-load the Hono JSX renderer (`ssr/render-page.tsx`) and the active theme.
   - Pages with no interactive Vue islands or prose enhancements emit **0 `<script type="module">` tags**.
2. **D1 Sessions API & Read Replication (`@openrin/core` + `@openrin/server`)**:
   - Read queries open D1 Sessions (`withSession`) so Cloudflare routes reads to the nearest D1 read replica.
   - Mutating API requests capture and propagate the D1 bookmark via the `rin_d1_bm` `HttpOnly` cookie and `X-D1-Bookmark` header for read-your-writes consistency.
   - `Server-Timing` reports detailed per-step timing (`d1`, `replica/primary`, region, SQL duration, auth, handler).
3. **D1 Fast Reader (`@openrin/core/fast-reader`)** batches page queries into a single round trip per SSR render.
4. **Cache Invalidation** bumps `cache_epoch` whenever entries, comments, friends, modules, user profiles, or theme settings change.

---

## Storage & `/blob/*` Proxy

- **Dynamic R2 Detection (`resolveR2Bucket`)**: Checks `MEDIA_BUCKET`, `R2_BUCKET`, `R2`, and any R2 bucket bound dynamically via the Cloudflare Dashboard—no code changes or rebuilds required.
- **S3-Compatible Storage**: Supports both Virtual-Hosted and Path-Style URLs (`s3ForcePathStyle`), optional folder prefix (`s3Folder`), and custom public domain (`s3AccessHost`).
- **Unified `/blob/*` Proxy**: Serves R2 objects and private S3 objects (when `s3AccessHost` is omitted) with hardened headers (`X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, and `Content-Disposition: attachment` for active MIME types like SVG/HTML).

---

## Build-Time Community Plugins (`RIN_PLUGINS`)

- During `bun run build` (or `bun run plugins:sync`), `scripts/fetch-plugins.ts` reads `RIN_PLUGINS`, downloads GitHub tarballs (`codeload.github.com`) or local paths, validates `rin-plugin.json`, and generates `apps/web/src/generated/plugins.ts` + `plugin-styles.json`.
- When `RIN_PLUGINS` is unset, deterministic empty stubs are emitted so default builds incur **zero network calls and zero runtime overhead**.
- Community themes register into `THEME_METADATA_LIST` and `loadActiveTheme()`; community feature modules register into `Admin → Modules`, mount Hono routes under `/api/v1/plugins/<id>` guarded by `requireFeature`, and optionally inject nav items, stylesheets, or `headHtml`/`bodyEndHtml`.

---

## Content, Auth & Security

- **Pre-Render & Sanitize**: Rich Markdown (Shiki, KaTeX, Mermaid SVG) compiles in the Admin browser and passes through `sanitizeRenderedHtml` on the Worker before saving.
- **3-Role RBAC & Profile**: `admin`, `author`, and `member`, backed by PBKDF2-SHA256 passwords and HMAC-SHA256 session tokens or Personal Access Tokens (`rin_pat_...`). Logged-in users can update their display name, email, avatar, and password via `PATCH /v1/auth/profile`.
- **Spam Protection**: Optional **Cloudflare Turnstile** verification protects public comment submissions (`POST /api/v1/comments`) and friend link applications (`POST /api/v1/friends/apply`), while authenticated administrators bypass it.
- **Backup & Import (`rin-export-v1`)**: Full `.zip` backup export and import (entries, translations with `sort_order`, media assets, aliases, moments, comments, friends) via `GET/POST /api/v1/admin/import/*`.
