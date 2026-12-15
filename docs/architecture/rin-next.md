# Rin Next (v1.0) Architecture RFC

## 1. Goals & Design Principles

Rin Next is a clean-slate redesign of Rin built for edge performance, strict architectural modularity, and long-term maintainability (both human and AI-assisted).

Core engineering principles:

1. **Clean Acyclic Architecture**: Strict unidirectional package dependency graph (DAG). UI primitives never know about routing or API state; Astro themes never query D1 directly; all network contracts share Valibot schemas in `@rin/contracts`.
2. **Edge-First Performance (Cloudflare Free Tier Compatible)**: Minimal runtime footprint requiring only **Cloudflare Worker + D1**. Optional bindings (`R2_BUCKET`, `TASK_QUEUE`, Cron) degrade gracefully via `ctx.waitUntil` and DB/external S3 fallbacks.
3. **Pre-rendered Content + Edge Caching + Islands**: Heavy Markdown compilation (Shiki syntax highlighting, KaTeX math, Mermaid SVG diagrams) executes in the Admin browser during authoring/editing. The Edge Worker strictly allowlist-sanitizes submitted HTML/SVG (with a lightweight `marked` fallback for headless API writes), renders pages with Astro 7 Edge SSR, caches public HTML via Cloudflare Cache API keyed by `cache_epoch`, and hydrates only interactive regions as Vue 3 Islands.
4. **Unified Vue 3 Component Model**: `@rin/ui` provides accessible, Tailwind v4 + Reka UI components used seamlessly for zero-JS SSR inside Astro themes, interactive Islands, and the standalone Admin SPA.
5. **Dual Deployment Topology**: Single-Worker All-in-One deployment by default (Hono API + Astro SSR + optional embedded `/admin/*` static assets), with native support for disabling embedded Admin (`RIN_DISABLE_EMBEDDED_ADMIN=true`) and deploying `apps/admin` as a standalone SPA anywhere.

---

## 2. Monorepo Acyclic Dependency Graph (DAG)

```text
Level 0 (Pure Leaf Contracts & Utilities)
  ├── packages/contracts     (@rin/contracts: Valibot schemas, DTOs, RBAC types, Feature/Theme contracts)
  ├── packages/i18n          (@rin/i18n: 4-locale typed dictionaries, prefix-except-default routing)
  ├── packages/markdown      (@rin/markdown: ./edge allowlist sanitizer + marked fallback; ./browser pre-renderer)
  ├── packages/db            (@rin/db: Drizzle SQLite/D1 schema, FTS5 migration SQL, createDb)
  └── packages/ui            (@rin/ui: Vue 3 + Tailwind v4 + Reka UI design system primitives & tokens)

Level 1 (Domain & SDK)
  ├── packages/core          (@rin/core: RBAC policy, FeatureRegistry, Edge Cache, Direct/Http DataProvider)
  └── packages/theme-sdk     (@rin/theme-sdk: RinTheme contract, ViewModels, settingsSchema resolver)

Level 2 (Themes & API Server)
  ├── packages/theme-next    (@rin/theme-next: Editorial Minimalism .astro theme)
  ├── packages/theme-classic (@rin/theme-classic: Cleaned-up Classic card .astro theme)
  └── packages/server        (@rin/server: Hono API, dual-mode Auth, CORS allowlist, Queue/Cron runtime)

Level 3 (Deployable Applications)
  ├── apps/admin             (Vue 3 + Vite SPA: /admin/ embedded or / standalone)
  └── apps/web               (Unified Cloudflare Worker: Hono API + Astro 7 SSR + Islands + optional /admin assets)
```

Strict boundary invariants:

- No circular dependencies between packages.
- `@rin/ui` MUST NEVER depend on `@rin/core`, `@rin/server`, `vue-router`, or app state.
- Themes (`@rin/theme-*`) MUST ONLY depend on `@rin/theme-sdk`, `@rin/ui`, `@rin/i18n`, and `@rin/contracts`. They receive typed ViewModels and never access `cloudflare:workers` or `@rin/db`.
- `@rin/markdown/edge` MUST remain pure JS/Web-standard with zero DOM or Node `fs` dependencies so it runs cleanly in `workerd`.

---

## 3. Rendering, Pre-Render & Edge Cache (`cache_epoch`) Architecture

### Write Path (Authoring / Publishing)

1. Author writes Markdown in the Admin CodeMirror 6 split editor.
2. `@rin/markdown/browser` renders full HTML (with Shiki, KaTeX, Mermaid SVG hooks), extracts `plainText`, `toc`, and `features` flags, tagged with `renderVersion`.
3. Client submits both `contentMd` and pre-rendered `renderedHtml` to `@rin/server`.
4. Worker runs `sanitizeRenderedHtml` (strict allowlist stripping `<script>`, `<iframe>`, `on*` events, `javascript:` URIs, SVG `<foreignObject>`) before persisting to `entry_translations`.
5. Headless API callers omitting `renderedHtml` fall back to `renderMarkdownEdgeFallback(contentMd)` (`marked` + sanitizer).
6. Any public-facing mutation increments `cache_epoch` in `site_settings` (plus targeted Cache API purges), immediately invalidating cached Edge SSR responses.

### Read Path (Visitor Requests)

1. `apps/web` checks Cloudflare Cache API (`caches.default`) using `buildEdgeCacheKey(request.url, cacheEpoch)` for anonymous `GET` requests.
2. On cache miss, `DirectDataProvider` reads pre-compiled HTML from D1 and passes typed ViewModels into the active `.astro` theme template (`Home`, `Entry`, `NotFound`).
3. Pure static pages ship **0 KB of client JS**. Interactive features mount explicitly as Astro Islands (`client:idle` / `client:visible`).

---

## 4. Theme SDK (`@rin/theme-sdk`) & `.astro` Theme Contract

- Each theme exports a `RinTheme` object (`id`, `name`, `version`, `description`, `settingsSchema`, `pages: { Home, Entry, NotFound }`).
- `settingsSchema` declaratively defines theme customization fields (`text`, `color`, `select`, `boolean`, `number`, `textarea`) used by Admin to dynamically render settings forms without per-theme admin code.
- **Built-in Themes**:
  - `@rin/theme-next`: Modern Digital Editorial Minimalism (default).
  - `@rin/theme-classic`: Refined warm rounded-card layout preserving classic Rin ergonomics.
- **Hot-Switching & Pruning**: Both official themes are registered in `apps/web/rin.config.ts` and switchable at runtime via `site_settings`. Developers building single-theme deployments can prune `REGISTERED_THEMES` in `rin.config.ts` to minimize Worker bundle size.

---

## 5. Declarative `FeatureManifest` Architecture & Built-in Modules

Core capabilities (Posts, Custom Pages, Tags/Archives, Media, Multi-locale, 3-role RBAC, RSS/Sitemap) are always active. Extended capabilities register as declarative `FeatureManifest` modules with independent enable/disable state stored in `site_settings`:

1. `comments` — Guest & authenticated comments, moderation, webhook notifications.
2. `search` — Multi-lingual full-text search powered by D1 FTS5 (`entries_fts`).
3. `moments` — Short-form microblog/status stream.
4. `friends` — Blogroll links, public application flow, optional Cron health checks.
5. `analytics` — Lightweight privacy-friendly PV + HyperLogLog UV tracking.
6. `ai-summary` — OpenAI-compatible summary generation via Queue or `ctx.waitUntil` fallback.
7. `importer` — Migration toolkit for Rin v0.3.x D1 exports, Markdown frontmatter bundles, and WordPress XML.

Disabled modules automatically hide their navigation links, reject API calls cleanly (`404`/`403` disabled state), and omit optional Islands.

---

## 6. Database Schema & Multi-Lingual FTS5 Design (D1 / SQLite)

Key tables in `@rin/db`:

- **Identity & Auth**: `users` (`id`, `username`, `email`, `passwordHash`, `role`, `status`), `oauthAccounts`, `sessions` (`id`, `userId`, `tokenHash`, `refreshTokenHash`, `expiresAt`, `revokedAt`), `apiTokens` (`id`, `userId`, `name`, `tokenHash`, `prefix`, `scopes`, `lastUsedAt`, `expiresAt`).
- **Content**: `entries` (`id`, `slug`, `type` ['post' | 'page'], `status` ['draft' | 'published' | 'archived'], `authorId`, `coverImage`, `pinned`, `listed`, `publishedAt`), `entryTranslations` (`id`, `entryId`, `locale`, `title`, `summary`, `aiSummary`, `contentMd`, `renderedHtml`, `tocJson`, `featuresJson`, `renderVersion`, `renderMode`, `plainText`), `tags`, `entryTags`.
- **Modules & Config**: `comments`, `moments`, `friends`, `entryStats`, `mediaAssets`, `siteSettings` (`key`, `valueJson`, `isPublic`, `updatedAt`).
- **Search Virtual Table**: `entries_fts` (`USING fts5(entry_id UNINDEXED, locale UNINDEXED, title, summary, plain_text, tokenize='unicode61')`).

### Multi-lingual URL & Fallback Policy

- Supported UI & Content locales: `zh-CN`, `zh-TW`, `en`, `ja` (normalized URL segments `zh-cn`, `zh-tw`, `en`, `ja`).
- **Prefix-except-default**: Default locale uses clean paths (`/`, `/post/:slug`); non-default locales use `/:locale/...` (`/en/`, `/en/post/:slug`).
- Non-default locale feeds hide untranslated entries by default (configurable via `i18n.showUntranslatedInList`), while direct visits to an untranslated slug gracefully fall back to the default/primary translation with an explicit `isFallbackLocale` notice and `<link rel="alternate" hreflang="...">` SEO tags.

---

## 7. Security, 3-Role RBAC & Dual-Mode Authentication

### 3-Role RBAC

- `admin`: Full site management, user/role management, module & theme settings, all entries/comments/friends/media.
- `author`: Create/edit/publish own entries and moments, upload media.
- `member`: Authenticated reader profile, comment creation, friend link submission.
- **Invariant**: The last active `admin` user cannot be downgraded or deleted.

### Dual-Mode Auth

- **Passwords**: WebCrypto PBKDF2-SHA256 (100,000 iterations, 16-byte random salt, constant-time comparison).
- **Same-origin Embedded Admin**: `POST /api/v1/auth/login` (`mode: "cookie"`) creates a D1 session record and sets an `HttpOnly; Secure; SameSite=Lax` cookie containing an HMAC-SHA256 signed session payload.
- **Detached Cross-Origin Admin**: Dynamic CORS middleware validates `Origin` against `admin.cors_origins` in `site_settings`. Detached Admin authenticates with `mode: "token"` using short-lived HMAC-SHA256 Access Tokens (`Authorization: Bearer`) + revocable Refresh Tokens backed by D1 `sessions`.
- **Personal Access Tokens (PAT)**: Prefixed `rin_pat_...`, SHA-256 hashed in `api_tokens`, valid via `Authorization: Bearer`.

---

## 8. Deployment Topology (Free Tier All-in-One vs Detached Admin)

1. **Default All-in-One Worker**:
   - `bun run build` builds `apps/admin` (base `/admin/`), builds `apps/web` (Astro 7 + Cloudflare Worker + Vue 3), and copies Admin assets into `apps/web/dist/client/admin/`.
   - Static `apps/web/wrangler.jsonc` requires only **Worker + D1 (`DB`)**.
   - Zero required environment variables or GitHub Secrets: first visit to `/admin` runs the Web Setup Wizard (`POST /api/v1/setup`) to create the primary `admin`, initial site settings, and auto-generated signing secret.
2. **Detached Admin SPA**:
   - Set `RIN_DISABLE_EMBEDDED_ADMIN=true` on the main Worker (all `/admin*` requests return `404` on the main domain).
   - Build Admin independently via `RIN_ADMIN_BASE=/ VITE_API_BASE=https://blog.example.com bun run build:admin:standalone` and deploy to Cloudflare Workers Static Assets, Cloudflare Pages, Vercel, or local environment.
   - Add the Admin origin to `admin.cors_origins` in settings.

---

## 9. 6-Phase Implementation Roadmap

- **Phase 1 (Current)**: Architecture RFC, AI-maintainable monorepo scaffolding, complete D1 schema + FTS5 DDL, core packages (`contracts`, `i18n`, `markdown`, `db`, `ui`, `core`, `theme-sdk`, `theme-next`, `theme-classic`, `server`), unified Worker (`apps/web`), Admin skeleton (`apps/admin` Setup/Login/Dashboard), full verification suite.
- **Phase 2**: Auth & User Lifecycle (OAuth pluggable framework + GitHub provider, PAT management UI, 3-role RBAC user administration, CORS origin management).
- **Phase 3**: Authoring & Media Pipeline (Entries/Pages multi-lingual CRUD, CodeMirror 6 + full browser Shiki/KaTeX/Mermaid pre-renderer, R2/S3 media uploads, FTS5 sync triggers, Edge Cache invalidation).
- **Phase 4**: Reader Experience & Dual Theme Polish (Full `theme-next` & `theme-classic` templates for Archive/Tags/Pages/Entry TOC, `hreflang` SEO, RSS/Atom/Sitemap feeds, dynamic `settingsSchema` form renderer in Admin).
- **Phase 5**: Seven First-Party `FeatureManifest` Modules (Comments, D1 FTS5 Search Island, Moments, Friends + Cron checker, PV/UV HyperLogLog analytics, AI Summary Queue/`waitUntil`, v0.3.x/Markdown/WordPress importer).
- **Phase 6**: Deployment DX & Hardening (One-click Deploy template, detached Admin CI workflow, Free Tier CPU & bundle size benchmarks, E2E Playwright/Miniflare integration tests).
