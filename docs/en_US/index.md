# Rin Documentation

Welcome to the Rin documentation. All guides are written in standard Markdown so you can read them directly on GitHub or on the documentation site.

## Guides

- [Core Features](./features.md): Edge speed, Static Page Cache, ultra-lightweight Free Tier micro-kernel, and empty-shell pluggable architecture.
- [Quick Start](./guide/quick-start.md): Deploy to Cloudflare Workers + D1 or start a local development environment.
- [Deploy Guide](./guide/deploy.md): Deploy to Cloudflare Workers with `openRin/rin-template`, choose a release channel, and configure media storage.
- [Migrating from Rin v0.3.x](./guide/migration-v0.md): Export from the archived `legacy` branch (`v0.3.2`) and migrate cleanly to Rin v1.
- [User Handbook](./guide/user-handbook.md): Complete guide to every built-in and opt-in plugin across writing, media cropping, community, notifications, analytics, AI, backup, and MCP.
- [Best Practices](./guide/best-practices.md): Free Tier optimization, caching and freshness strategy, security checklist, and troubleshooting.
- [Install & Manage Plugins](./guide/plugins.md): Install plugins and themes from the admin panel or with `RIN_PLUGINS`.
- [Plugin Development](./plugins/overview.md): Guides for building your own plugins and themes:
  - [Architecture & Manifest](./plugins/overview.md)
  - [Theme Development](./plugins/theme-development.md)
  - [Feature Modules & Server](./plugins/module-development.md)
  - [Admin UI Extensions](./plugins/admin-extensions.md)
  - [Plugin Examples](./plugins/examples.md)
  - [Best Practices & Pitfalls](./plugins/best-practices.md)
  - [Testing & Publishing](./plugins/testing-and-publishing.md)
- [API & MCP](./guide/api-and-mcp.md): Create access tokens, call the REST API, and connect AI clients.
- [Static Page Cache](./r2-mirror.md): Pre-render public pages as static HTML in Cloudflare R2 and serve them through CDN without hitting the Worker on every read.
- [Architecture](./architecture.md): Repository layout, how requests are handled, and optional Cloudflare bindings.
- [Edge Core](./edge-kernel.md): Overview of Rin's underlying `@openrin/edge-core` runtime layer and how to use it standalone.

## Project Links

- [README (English)](../../README.md)
- [README (简体中文)](../../README_zh_CN.md)
- [Contributing (English)](../../CONTRIBUTING.md)
- [Contributing (简体中文)](../../CONTRIBUTING_zh_CN.md)
- [Engineering Guidelines (`AGENTS.md`)](../../AGENTS.md)
