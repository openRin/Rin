# Rin Documentation

Welcome to the Rin documentation. All guides are written in standard Markdown so you can read them directly on GitHub or on the documentation site.

## Guides

- [Features Overview](./features.md): Edge speed, R2 write-through mirror, ultra-lightweight Free Tier micro-kernel, and empty-shell pluggable architecture.
- [Quick Start](./guide/quick-start.md): Deploy to Cloudflare Workers + D1 or start a local development environment.
- [Deploy Guide](./guide/deploy.md): GitHub Actions, Cloudflare Git integration, local CLI, media storage, and migrating from Rin v0.
- [User Handbook](./guide/user-handbook.md): Complete guide to every built-in and opt-in plugin across writing, media cropping, community, analytics, AI, backup, and MCP.
- [Operational Best Practices](./guide/best-practices.md): Free Tier optimization, caching and freshness strategy, security checklist, and troubleshooting.
- [Community Plugins & Themes](./guide/plugins.md): Install plugins and themes from the admin panel or with `RIN_PLUGINS`.
- [Plugin Development](./plugins/overview.md): Guides for building your own plugins and themes:
  - [Plugin Architecture & Manifest](./plugins/overview.md)
  - [Theme Development Guide](./plugins/theme-development.md)
  - [Feature Plugin Development](./plugins/module-development.md)
  - [Admin Console Extensions](./plugins/admin-extensions.md)
  - [Plugin Examples](./plugins/examples.md)
  - [Plugin Best Practices & Pitfalls](./plugins/best-practices.md)
  - [Local Dev, Testing & Publishing](./plugins/testing-and-publishing.md)
- [API Tokens & MCP Server](./guide/api-and-mcp.md): Create access tokens, call the REST API, and connect AI clients.
- [R2 Write-Through Mirror](./r2-mirror.md): Serve public pages from Cloudflare CDN and R2 without hitting the Worker on every read.
- [Architecture](./architecture.md): Repository layout, how requests are handled, and optional Cloudflare bindings.
- [Edge Core (@openrin/edge-core)](./edge-kernel.md): Overview of Rin's underlying runtime layer and how to use it standalone.

## Project Links

- [README (English)](../../README.md)
- [README (简体中文)](../../README_zh_CN.md)
- [Contributing (English)](../../CONTRIBUTING.md)
- [Contributing (简体中文)](../../CONTRIBUTING_zh_CN.md)
- [Engineering Guidelines (`AGENTS.md`)](../../AGENTS.md)
