# Architecture

Rin is a monorepo with strict downward dependencies. UI primitives stay pure, themes never talk to the database, and the Edge Worker stays tiny for fast cold starts.

---

## Workspace Map

```text
packages/
  contracts      Shared DTOs, routes, feature definitions, Valibot schemas
  i18n           Typed UI dictionaries (zh-CN, zh-TW, en, ja) and route helpers
  markdown       Browser renderer (Shiki, KaTeX, Mermaid) + Edge HTML/SVG sanitizer
  db             Drizzle SQLite/D1 schema and SQL migrations
  ui             Vue 3 UI primitives and design tokens

  core           RBAC rules, site settings store, Edge batch reader, webhooks
  theme-sdk      Theme contract (`defineTheme`), ViewModels, Hono JSX helpers, settings resolver

  theme-classic  Rin Classic theme (floating navbar & rounded cards)
  theme-shiue    Shiue Masonry theme (waterfall cards & crisp typography)
  server         Hono REST API, WebCrypto auth, RSS/Atom/Sitemap, Cron & Queue handlers

apps/
  admin          Vue 3 + Vite Admin SPA (/admin/ embedded or / standalone)
  web            Cloudflare Worker entrypoint, Hono JSX SSR engine, minimal Vue Islands
```

---

## Request Flow

1. **Worker Shell (`apps/web/src/worker.ts`)** routes requests directly without booting heavy bundles until needed:
   - Static `/assets/*` and `/admin/assets/*` serve directly from `ASSETS` with immutable cache headers.
   - Public `GET` pages check Cloudflare PoP `caches.default` first (with stale-while-revalidate refresh).
   - `POST /api/v1/analytics/visit` and `GET /api/v1/analytics/stats/:entryId` lazy-load the lightweight `@rin/server/analytics` Hono sub-app (zero Drizzle/Admin bundle), using 1-RTT `DB.batch()` + `waitUntil` atomic upsert.
   - Other API calls lazy-load `@rin/server`; SSR misses lazy-load the Hono JSX renderer (`ssr/render-page.tsx`) + the active theme.
   - Pages with no interactive Vue islands or prose enhancements emit **0 `<script type="module">` tags**.
2. **D1 Fast Reader (`@rin/core/fast-reader`)** batches queries into a single round trip per render.
3. **Cache Invalidation** bumps `cache_epoch` whenever content, comments, friends, modules, or theme settings change.

---

## Content & Auth

- **Pre-Render & Sanitize**: Rich Markdown (Shiki, KaTeX, Mermaid SVG) compiles in the Admin browser and passes through `sanitizeRenderedHtml` on the Worker before saving.
- **3-Role RBAC**: `admin`, `author`, and `member`, backed by PBKDF2-SHA256 passwords and HMAC-SHA256 session tokens or Personal Access Tokens (`rin_pat_...`).
- **Modular Features**: `comments`, `search` (D1 FTS5), `moments`, `friends`, `analytics` (HyperLogLog UV), `ai-summary`, and `importer` register through `FeatureManifest` and guard both routes and UI when disabled.
