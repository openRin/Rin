# Rin Documentation

Welcome to the Rin documentation. All guides are written in pure GitHub-Flavored Markdown so they can be read directly on GitHub or rendered by the documentation site.

## Guides

- [Quick Start](./guide/quick-start.md) — Deploy to Cloudflare in one click or start local development in minutes
- [Deploy Guide](./guide/deploy.md) — Deploying to Cloudflare Workers + D1, GitHub Actions, zero-rebuild dynamic Cloudflare bindings, S3 storage, Turnstile, and migrating from Rin v0 (`main`)
- [Community Plugins & Themes (`RIN_PLUGINS`)](./guide/plugins.md) — Installing via Admin GitHub App or `RIN_PLUGINS`, and authoring standalone plugins with `@openrin/*` SDKs
- [API Tokens & MCP Server](./guide/api-and-mcp.md) — Authenticating REST API requests and connecting AI clients via the built-in Streamable HTTP MCP endpoint (`/api/mcp`)
- [R2 Write-Through Mirror](./r2-mirror.md) — How 0-Worker reads, ~20ms live sync, and dual-bucket XSS isolation work
- [Architecture](./architecture.md) — Workspace boundaries, Worker request flow, D1 Read Replication, dynamic Cloudflare bindings, media variants, render engine versioning, and plugin build pipeline

## Project Links

- [README (English)](../../README.md)
- [README (简体中文)](../../README_zh_CN.md)
- [Contributing (English)](../../CONTRIBUTING.md)
- [Contributing (简体中文)](../../CONTRIBUTING_zh_CN.md)
- [Engineering Guidelines (`AGENTS.md`)](../../AGENTS.md)
