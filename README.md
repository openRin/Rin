# Rin

English | [简体中文](./README_zh_CN.md)

[![CI](https://github.com/openRin/Rin/actions/workflows/ci.yml/badge.svg)](https://github.com/openRin/Rin/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

An edge-first, modular open-source blogging platform built on **Hono JSX**, **Vue 3**, **Hono**, **Drizzle ORM**, **Vite 8**, **Pure Less**, and **Cloudflare Workers + D1**.

---

## Quick Start

```bash
bun install
bun run db:migrate:local
bun run dev
```

Open `http://localhost:4321` to preview the public site. For the Admin panel in local development, either build & assemble it once (`bun run build:admin && bun run assemble:embedded-admin`) and visit `http://localhost:4321/admin/setup`, or run `bun run dev:admin` alongside `bun run dev`.

## Deploy to Cloudflare (Free Tier)

Only **Cloudflare Workers** + **D1** are required—no mandatory environment variables.

```bash
bun install
bun run deploy
```

See [Deploy Guide](./docs/guide/deploy.md) for GitHub Actions, zero-rebuild dynamic R2 binding, S3 storage, Turnstile, and migrating from Rin v0 (`main`).

---

## Highlights

- **Blazing Fast at the Edge** — Workers-native Hono JSX SSR paired with Cloudflare PoP cache (`caches.default`), **D1 Sessions API & Read Replication** (`rin_d1_bm` bookmark propagation), detailed `Server-Timing` diagnostics, 1-RTT D1 batch queries, and selective Vue 3 Islands (0 JS on static prose pages).
- **Built-in & Community Themes** — **Rin Classic** (3-track centered navbar, classic/compact/fixed/static/reveal variants, solid/bordered cards) and **Shiue** (minimalist waterfall masonry), plus **build-time community themes** via `RIN_PLUGINS`.
- **Rich Markdown** — Shiki syntax highlighting, KaTeX math, and Mermaid diagrams render in the Admin browser during writing and sanitize safely on the Worker (`sanitizeRenderedHtml`).
- **Modular & Extensible** — Toggleable built-in modules (**Comments** with Shiue-style modal composer & nested replies, **FTS5 Search**, **Moments**, **Friends**, **PV/UV Analytics**, **AI Summary & Translation**, **Backup & Importer** supporting Markdown, WordPress XML, and Rin `.zip` `rin-export-v1` archives) plus **build-time community modules** via `RIN_PLUGINS`.
- **Zero-Rebuild R2 & S3 Storage** — Auto-detects any R2 bucket bound dynamically in the Cloudflare Dashboard (`MEDIA_BUCKET` or any binding name), with full S3-compatible storage (`s3ForcePathStyle`, `s3Folder`, `/blob/*` private proxy) and **Cloudflare Turnstile** spam protection.
- **Multi-Lingual & Author Experience** — Built-in UI & content localization for `zh-CN`, `zh-TW`, `en`, and `ja`, drag-and-drop entry translation ordering, user profile editing (display name, email, avatar upload, password), zero-CLS global Toast notifications, and modal/popover forms.

---

## Common Commands

| Command | Description |
| :--- | :--- |
| `bun run dev` | Start unified Vite + Wrangler Worker dev server (`apps/web`) |
| `bun run dev:admin` | Start standalone Admin SPA Vite dev server (`apps/admin`) |
| `bun run plugins:sync` | Fetch & generate community plugins configured in `RIN_PLUGINS` |
| `bun run lint` | Run Biome formatting & lint checks |
| `bun run check` | Typecheck all workspaces (`TypeScript 7` + `@vue/content-mapper`) |
| `bun run test` | Run unit & integration tests across packages, web, and scripts |
| `bun run build` | Sync plugins, build Admin + Web Worker, and assemble embedded `/admin/` |
| `bun run deploy` | Build and deploy unified Worker + apply D1 migrations |

---

## Documentation

- [Documentation Index](./docs/README.md)
- [Architecture](./docs/architecture.md)
- [Deploy Guide](./docs/guide/deploy.md)
- [API Tokens & MCP Server](./docs/guide/api-and-mcp.md)
- [Community Plugins & Themes (`RIN_PLUGINS`)](./docs/guide/plugins.md)
- [Contributing](./CONTRIBUTING.md)
- [Security Policy](./SECURITY.md)
- [License (MIT)](./LICENSE)
