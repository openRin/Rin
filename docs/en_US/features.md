# Core Features

Rin is an open-source, modular blogging platform built on Cloudflare's free tier. You don't need to rent a server, babysit a database, or choose between static-site speed and dynamic features—writing, comments, search, multilingual support, analytics, AI summaries, and static page caching all work out of the box.

## Who Rin Is For

- **Independent bloggers and writers** who want a fast, clean, server-free blog with great Markdown and multilingual support.
- **Site owners migrating from legacy setups** who are tired of VPS renewals, backups, and security patches, or want to move cleanly from Rin v0.3.x, WordPress, or local Markdown folders.
- **Builders and developers** who appreciate a clean plugin architecture, standard REST API and MCP agent integration, or want to craft custom themes and extensions.

## Why Choose Rin

### Key Highlights

- **Zero-server cost**: Runs completely on the Cloudflare Workers, D1, and Queues free tier.
- **Static-site speed**: With Static Page Cache enabled, public posts, archives, and feeds are served from R2 via Cloudflare CDN with **0 Worker requests**.
- **Ultra-lightweight**: The compiled Worker bundle is roughly **320 KiB gzip** for minimal cold starts; pure reading pages ship **zero module JS**, lazily loading syntax highlighting, math, and Mermaid diagrams only when needed.
- **Modular plugin ecosystem**: Ships with **9 platform core plugins + 14 built-in blog plugins** plus the default classic theme, and supports pruning or installing standalone plugins and themes.

![Rin Classic theme homepage](/screenshots/classic-home.webp)

### How Rin Compares

| Aspect | Traditional VPS Blog | Static Site Generator (SSG) | Rin (Edge Blog) |
| :--- | :--- | :--- | :--- |
| Server & ops cost | Paid VPS + ongoing patching | Free hosting | **0 servers** (Cloudflare free tier) |
| Reader load speed | Depends on origin & region | Blazing fast (global CDN) | **Blazing fast** (static R2 + edge cache) |
| Writing & publishing | Live web admin | Local edits + Git rebuilds | **Live web admin**, async background updates |
| Comments / search / stats / blogroll | Built in | Requires third-party SaaS | **Built in**, all data stays yours |
| Multilingual & AI tools | Often paid plugins | Manual duplicate trees | **4-locale support** + AI summaries & translation |
| Extensibility | Themes & plugins | Build-time plugins | **Unified plugin model**, toggle & deploy from Admin |

## Built-in Blog Capabilities

- **Writing & Organization**: Full Markdown editor with callouts, math formulas, Mermaid diagrams, fullscreen tables, built-in image cropper and cover picker, post password protection, opt-in hierarchical categories and revision history, plus multilingual post tabs.
- **Media & Moments**: Integrated media library (R2 / S3 signed direct uploads and BlurHash placeholders), lightweight Moments timeline, and Friend Links with self-service applications and localized avatars.
- **Comments & Search**: Nested comments with pre-moderation, cooldown protection, Turnstile bot verification, reader reply/approval email notices, Gravatar mirror support, and full-text search.
- **Analytics & AI**: Privacy-friendly PV/UV dashboard, time-series visit and comment charts, plus async AI summaries and batch translation via Workers AI or OpenAI-compatible APIs.
- **Open Formats & Backups**: Automatic RSS / Atom / JSON feeds, `sitemap.xml`, and `robots.txt`; full `.zip` backup import/export plus Markdown and WordPress XML migration.
- **Agent-Ready**: Scoped personal access tokens (`rin_pat_*`) and a built-in Streamable HTTP MCP endpoint (`/api/mcp`) ready for AI coding and writing assistants.

![Article reading page with syntax highlighting, math formulas, TOC, and comment drawer](/screenshots/article-reading.webp)

![Rin Admin overview dashboard](/screenshots/admin-dashboard.webp)

## Pick Your Path in 30 Seconds

| Your Goal | Where to Go |
| :--- | :--- |
| Deploy a brand-new Rin blog | [Quick Start](./guide/quick-start.md) (guided wizard, ~3 minutes) |
| Self-host on a VPS with Docker or Bun | [Self-Hosting & Docker](./guide/self-host.md) |
| Upgrade from legacy Rin v0.3.x (`legacy` branch) | [Migrating from Rin v0.3.x](./guide/migration-v0.md) |
| Learn everyday writing, notifications, caching & Admin | [User Handbook](./guide/user-handbook.md) |
| Install official or community plugins and themes | [Install & Manage Plugins](./guide/plugins.md) |
| Build your own theme or feature plugin | [Architecture & Manifest](./plugins/overview.md) |
| Dive into the layered architecture, caching & queues | [Architecture](./architecture.md) · [Edge Core](./edge-kernel.md) · [Static Page Cache](./r2-mirror.md) |
