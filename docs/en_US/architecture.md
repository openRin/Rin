# Architecture

Rin runs on **Cloudflare Workers + D1** with three simple rules: **serve static assets for free, keep the core kernel tiny, and build features as equal plugins.**

---

## Workspace Map

| Layer | Packages / Apps | Responsibility |
| :--- | :--- | :--- |
| **Foundations** | `contracts`, `i18n`, `markdown`, `db`, `ui` | DTOs & validator, 4-locale dictionaries, Markdown render/sanitize, D1 SQL helpers, Vue 3 UI primitives |
| **Micro-Kernel** | `plugin-kernel`, `edge-core` | Plugin lifecycle & DI; D1, R2, Queue, Static Engine, `<cf-live>`, declarative resources |
| **Blog Domain** | `core`, `theme-sdk`, `theme-classic`, `server` | RBAC & Fast Reader, Sync Micro-JSX, Classic theme, `auth`/`entries`/`media` + 10 feature plugins |
| **Apps** | `apps/web`, `apps/admin` | Worker edge gateway + SSR + zero-Vue TS islands; Vue 3 Admin SPA (served at `/admin/`) |
| **Tooling** | `scripts/` | Build-time plugin sync, `bun run deploy`, R2 mirror sync, `@openrin/*` SDK publisher |

> [!TIP]
> Community themes (like [Shiue](https://github.com/openRin/theme-shiue)) live in separate repos and are bundled statically at build time via `RIN_PLUGINS`—no runtime fetches required.

---

## How a Request Flows

1. **Static Assets First (0 Worker Requests)**
   `/assets/*`, `/fonts/*`, `/admin/`, and `/admin/assets/*` are served directly from Workers Static Assets without waking a Worker.
2. **Edge Cache for Public Pages**
   HTML pages, RSS/Atom/JSON feeds, and `/sitemap.xml` share `caches.default` and invalidate in O(1) via `cacheEpoch`.
3. **Live Regions via `/_live/*`**
   Dynamic widgets inside static pages refresh on demand through `/_live/boot.js`, `/_live/batch`, and `/_live/f`.
4. **APIs & Admin via `ServerPluginHost`**
   `/api/v1/admin/resources/*` serves declarative plugin CRUD automatically; other `/api/*` routes lazy-load their plugin handlers, and SSR misses lazy-load `renderer-jsx` + the active theme.

> [!NOTE]
> Pure reading pages without interactive islands or prose enhancers ship **0 `<script type="module">` tags**.

---

## Data Consistency & Optional Bindings

- **D1 Read Replication**: Reads hit the nearest D1 replica; writes propagate a `rin_d1_bm` cookie so you always read your own writes.
- **Single-RTT Page Queries**: `@openrin/core/fast-reader` batches page queries into one database round trip and falls back to the primary locale when a translation is missing.
- **Auto-Detected Bindings** (`packages/server/src/cf-bindings.ts`): Bind **R2**, **Workers AI**, **Queues**, **Images**, **Rate Limiter**, or **Analytics Engine** in the Cloudflare Dashboard to enable them automatically—everything still works on the Free Tier without them.
