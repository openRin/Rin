# Rin

English | [简体中文](./README_zh_CN.md)

[![CI](https://github.com/openRin/Rin/actions/workflows/ci.yml/badge.svg)](https://github.com/openRin/Rin/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

An edge-first, open-source blogging platform powered by **Astro**, **Vue 3**, **Hono**, **Drizzle ORM**, and **Cloudflare Workers + D1**.

---

## Quick Start

```bash
bun install
bun run db:migrate:local
bun run dev
```

Open `http://localhost:4321/admin/setup` to set your site name, language, and administrator account.

## Deploy to Cloudflare (Free Tier)

Only **Cloudflare Workers** + **D1** are required—no mandatory environment variables.

```bash
bun install
bun run deploy
```

See [Deploy Guide](./docs/guide/deploy.md) for GitHub Actions, detached Admin SPA deployment, and optional R2/Queues/Cron bindings.

---

## Highlights

- **Fast at the Edge** — Astro SSR paired with Cloudflare PoP cache (`caches.default`), D1 batch queries, and selective Vue 3 Islands. Zero JavaScript is shipped to static prose pages.
- **Built-in Themes** — **Rin Classic** (floating pill navbar + borderless rounded cards) and **Shiue** (minimalist waterfall masonry), live-customizable in Admin.
- **Rich Markdown** — Shiki syntax highlighting, KaTeX math, and Mermaid diagrams render in the Admin browser during writing and sanitize safely on the Worker.
- **Modular Features** — Toggleable **Comments**, **FTS5 Search**, **Moments**, **Friends**, **PV/UV Analytics**, **AI Summary & Translation**, and **Importer** (Markdown, WordPress XML, Rin JSON).
- **Multi-Lingual** — Built-in UI & content localization for `zh-CN`, `zh-TW`, `en`, and `ja`, with automatic `hreflang`, RSS, Atom, JSON Feed, and Sitemap.
- **Flexible Admin** — Serves embedded at `/admin/` by default, or deploys separately (`RIN_DISABLE_EMBEDDED_ADMIN=true` + standalone Admin SPA).

---

## Common Commands

| Command | Description |
| :--- | :--- |
| `bun run dev` | Start web & API Worker dev server |
| `bun run dev:admin` | Start standalone Admin dev server |
| `bun run lint` | Run Biome formatting & lint checks |
| `bun run check` | Typecheck all workspaces |
| `bun run test` | Run unit & integration tests |
| `bun run build` | Build Admin + Web Worker |
| `bun run build:admin:standalone` | Build detached Admin SPA (`RIN_ADMIN_BASE=/`) |

---

## Documentation

- [Architecture](./docs/architecture.md)
- [Deploy Guide](./docs/guide/deploy.md)
- [Contributing](./CONTRIBUTING.md)
- [Security Policy](./SECURITY.md)
- [License (MIT)](./LICENSE)
