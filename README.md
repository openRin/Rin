# Rin

English | [简体中文](./README_zh_CN.md)

[![CI](https://github.com/openRin/Rin/actions/workflows/ci.yml/badge.svg)](https://github.com/openRin/Rin/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Deploy Guide](https://img.shields.io/badge/Deploy%20to-Cloudflare-F38020?logo=cloudflare&logoColor=white)](./docs/en_US/guide/deploy.md)

An edge-first, modular open-source blogging platform built on **Sync Micro-JSX**, **Micro-Fetch Router**, **Typed Micro-DB** (pure D1 SQL), **Micro-Validator**, **Vue 3** (Admin SPA only), **zero-Vue vanilla TS Islands**, **Vite 8**, **Pure Less**, and **Cloudflare Workers + D1**.

---

## Quick Start

```bash
bun install
bun run db:migrate:local
bun run dev
```

Open `http://localhost:4321` to preview the public site. For the Admin panel in local development, either build & assemble it once (`bun run build:admin && bun run assemble:embedded-admin`) and visit `http://localhost:4321/admin/setup`, or run `bun run dev:admin` alongside `bun run dev`.

## Deploy to Cloudflare (Free Tier)

Only **Cloudflare Workers**, **D1**, and **Queues** are required—no mandatory environment variables.

The **only official installation and deployment method for users** is **[`openRin/rin-template`](https://github.com/openRin/rin-template)**:

1. Create a repository from [`openRin/rin-template`](https://github.com/openRin/rin-template).
2. Add `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` under **GitHub Actions → Secrets** (and optionally set `RIN_VERSION` to `release`, `rc`, `alpha`, `nightly`, or source-built `dev`, plus `SITE_DOMAIN` to enable 0-Worker `SITE_BUCKET` **Static Page Cache**).
3. Run the deploy workflow and visit `/admin/setup`.

> Cloning and building `openRin/Rin` (`main` branch, source-only `dev`) is strictly for contributors developing Rin core or built-in plugins.

See [Quick Start](./docs/en_US/guide/quick-start.md), [Deploy Guide](./docs/en_US/guide/deploy.md), and the [Migrating from Rin v0.3.x](./docs/en_US/guide/migration-v0.md) guide for upgrading from the archived `legacy` (`v0.3.2`) branch.

---

## Highlights

- **Blazing Fast at the Edge** — Asset-first Workers Static Assets (0 Worker requests for CSS/JS/fonts/Admin SPA), Sync Micro-JSX SSR paired with Cloudflare PoP cache (`caches.default`) and optional KV L2 cache (`CACHE_KV`) for HTML, feeds, and `/sitemap.xml` (canonical query normalization + O(1) `cache_epoch` invalidation), visibility-gated deduplicated analytics beacons, **D1 Sessions API & Read Replication** (`rin_d1_bm` bookmark propagation), detailed `Server-Timing` diagnostics, 1-RTT D1 batch queries, and zero-Vue vanilla TS Islands (0 JS on static prose pages).
- **Built-in & Community Themes** — Built-in **Rin Classic** (`@openrin/theme-classic`) with cover image toggles, plus community themes such as **[Shiue](https://github.com/openRin/theme-shiue)** installed via the **Admin GitHub App Plugin Manager** or `RIN_PLUGINS`, configured in a scalable Master-Detail Themes panel.
- **Rich Markdown** — GitHub-style Callouts (`NOTE`, `TIP`, `IMPORTANT`, `WARNING`, `CAUTION`), Shiki & edge syntax highlighting, KaTeX math, and Mermaid diagrams render cleanly and pass through `sanitizeRenderedHtml` on the Worker.
- **Modular & Extensible** — Toggleable built-in modules (**Comments** with modal composer & nested replies, **FTS5 Search**, **Moments**, **Friends**, **PV/UV Analytics**, **Analytics Insights** stacked time-series charts with tiered auto-compaction, **AI Summary & One-Click Batch Translation** via Cloudflare Queue, and **Backup & Importer** supporting Markdown, WordPress XML, and native `CompressionStream` Rin `.zip` `rin-export-v2` / `rin-export-v1` archives) plus build-time community modules and published `@openrin/*` npm packages across four channels (`release`, `rc`, `alpha`, `nightly`).
- **Cloudflare Free-Tier Native & Static Page Cache** — Runs on Worker + D1 + **Cloudflare Queues** (`TASK_QUEUE`, `max_batch_size: 1` within the 10ms CPU / 10k Queue ops/day Free Tier budget, with zero `waitUntil`), native `HTMLRewriter` sanitization, `node:crypto` `scrypt` hashing, and signed R2/S3 uploads. Auto-detects Dashboard-bound **R2** (`MEDIA_BUCKET`), **Workers AI**, **KV**, **Images**, **Rate Limiter**, and **Analytics Engine**, preserving Dashboard bindings across deploys (`scripts/cf-bindings.ts`). Optional **Static Page Cache** (`SITE_BUCKET` strictly isolated from `MEDIA_BUCKET`, with `/assets/*`, `/fonts/*`, and `/admin/*` served directly via free unlimited Workers Static Assets and automatic background HTML refresh when client asset hashes change) pre-renders public pages as static HTML in Cloudflare R2 for static-site speed with **0 Worker requests** and near-zero D1 reads.
- **Multi-Lingual & Author Experience** — Built-in UI & content localization for `zh-CN`, `zh-TW`, `en`, and `ja` with automatic base-locale fallback when translations are missing, Unicode & auto-numeric-ID slugs, drag-and-drop entry translation ordering, user profile & avatar cropping, zero-CLS global Toast notifications, and modal/popover forms.

---

## Common Commands

| Command | Description |
| :--- | :--- |
| `bun run dev` | Start unified Vite + Wrangler Worker dev server (`openrin dev`) |
| `bun run dev:admin` | Start standalone Admin SPA Vite dev server (`openrin dev --admin`) |
| `bun run plugins:sync` | Fetch & generate community plugins configured in `RIN_PLUGINS` |
| `bun run lint` | Run Biome formatting & lint checks |
| `bun run check` | Typecheck all workspaces (`TypeScript 7` + `@vue/content-mapper`) |
| `bun run test` | Run unit & integration tests across packages, web, and scripts |
| `bun run build` | Sync plugins, build Admin + Web Worker, and assemble embedded `/admin/` |
| `bun run deploy` | Build and deploy unified Worker, preserve Dashboard bindings, and apply D1 migrations |

---

## Documentation

- [Documentation Index](./docs/en_US/index.md)
- [Quick Start](./docs/en_US/guide/quick-start.md)
- [Deploy Guide](./docs/en_US/guide/deploy.md)
- [Migrating from Rin v0.3.x](./docs/en_US/guide/migration-v0.md)
- [API Tokens & MCP Server](./docs/en_US/guide/api-and-mcp.md)
- [Community Plugins & Themes (`RIN_PLUGINS`)](./docs/en_US/guide/plugins.md)
- [Static Page Cache](./docs/en_US/r2-mirror.md)
- [Architecture](./docs/en_US/architecture.md)
- [Contributing](./CONTRIBUTING.md)
- [Security Policy](./SECURITY.md)
- [License (MIT)](./LICENSE)
