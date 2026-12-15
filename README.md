# Rin Next (v1.0)

English | [简体中文](./README_zh_CN.md)

**Rin Next** is a clean-slate, edge-first modular blogging and publication platform built on **Astro 7**, **Vue 3**, **Hono**, **Drizzle ORM**, and **Cloudflare Workers + D1**.

---

## Architecture Highlights

- **Edge Performance & Partial Hydration**:
  - **Astro 7 SSR** paired with **Cloudflare Cache API (`caches.default`)** and automatic `cache_epoch` invalidation.
  - Zero JavaScript shipped to prose pages by default; interactive widgets (**Comments**, **Search**, **View Counter**, **Theme Toggle**, **Friend Application**, **Code Copy & Lightbox**) hydrate selectively as **Vue 3 Islands**.
  - Heavy Markdown highlighting (**Shiki**), math (**KaTeX**), and diagrams (**Mermaid SVG**) execute in the Admin browser during authoring (`browser-full`), while the Edge Worker runs only a lightweight zero-DOM HTML/SVG sanitizer (`@rin/markdown/edge`) + `marked` fallback for headless API writes.
- **Strict Acyclic Package Architecture**:
  - Clean separation across `@rin/contracts`, `@rin/i18n`, `@rin/markdown`, `@rin/db`, `@rin/ui`, `@rin/core`, `@rin/theme-sdk`, `@rin/theme-next`, `@rin/theme-classic`, `@rin/server`, `apps/admin`, and `apps/web`.
  - **100% Vue 3** UI (zero React anywhere) with Tailwind CSS v4 + Lucide icons.
- **Open Dual-Theme System (`@rin/theme-sdk`)**:
  - Built-in **Rin Next Editorial** (`@rin/theme-next`) and **Rin Classic** (`@rin/theme-classic`), hot-switchable from Admin with declarative `settingsSchema`.
- **7 Modular Features (`FeatureManifest`)**:
  - Dynamic enable/disable switches with automatic route/API guards (`403 MODULE_DISABLED`) and UI hiding:
    - **Comments** (guest & user replies, moderation queue, HMAC webhooks)
    - **Full-Text Search** (D1 FTS5 + operator sanitizer + CJK fallback)
    - **Moments** (lightweight microblog stream)
    - **Friends** (blogroll curation, public applications, Cron health checks)
    - **Analytics** (privacy-first PV counter & pure-TS HyperLogLog UV estimator)
    - **AI Summary** (OpenAI-compatible article summaries via Queue / `ctx.waitUntil`)
    - **Content Importer** (Markdown frontmatter, WordPress WXR XML, Rin v0.3.x JSON)
- **Multi-Lingual Content & UI (`zh-CN`, `zh-TW`, `en`, `ja`)**:
  - Prefix-except-default routing (`/post/:slug` vs `/en/post/:slug`), `hreflang` alternates in SSR & `/sitemap.xml`, and localized `/rss.xml`, `/atom.xml`, `/feed.json` feeds.
- **Flexible Deployment Topology**:
  - **Default Unified Worker** (Worker + D1 Free Tier, zero required secrets, browser Setup Wizard at `/admin/setup`).
  - **Detached Mode** (`RIN_DISABLE_EMBEDDED_ADMIN=true` + standalone Admin SPA with `RIN_ADMIN_BASE=/` and dynamic CORS + Bearer token auth).

---

## Workspace Commands

```bash
bun install                  # Install dependencies
bun run dev                  # Start Astro + Hono Worker dev server (apps/web)
bun run dev:admin            # Start standalone Admin SPA dev server (apps/admin)

bun run test                 # Run unit & integration test suite
bun run lint                 # Check code formatting & lint rules with Biome
bun run check                # Run TypeScript, vue-tsc, and astro check across all 12 workspaces
bun run build                # Build Admin + Web Worker and assemble embedded /admin assets
bun run build:admin:standalone # Build detached Admin SPA (RIN_ADMIN_BASE=/)

bun run db:generate          # Generate Drizzle SQL migrations
bun run db:migrate:local     # Apply D1 migrations locally
bun run deploy               # Automated D1 provisioning, remote migration, build & deploy
```

See [Deployment Guide](./docs/guide/deploy.md) and [Architecture RFC](./docs/architecture/rin-next.md) for details.
