# Quick Start

Rin runs on the Cloudflare Workers, D1, and Queues free tier. You do not need your own server, paid bindings, or mandatory environment variables to get started.

## Deploy to Cloudflare

There are three ways to deploy (see the [Deploy Guide](./deploy.md) for full details):

- Fork + GitHub Actions (recommended): Fork [openRin/Rin](https://github.com/openRin/Rin) (including the `next` branch), add `CLOUDFLARE_API_TOKEN` (with **Workers Scripts**, **D1**, and **Queues** Edit permissions) and `CLOUDFLARE_ACCOUNT_ID`, and run the workflow. If you have a custom domain, you can later add `SITE_DOMAIN` to enable the R2 mirror.
- Cloudflare Workers Git integration: Import your fork in the Cloudflare Dashboard (set the branch to `next`, build command to `bun run build`, and deploy command to `bun run deploy`), then bind a D1 database named `DB` and a Queue named `TASK_QUEUE`.
- Local CLI: Run `bun x wrangler login` followed by `bun run deploy`.

## Local Development

You will need [Bun](https://bun.sh/) (1.3 or newer).

```bash
git clone -b next https://github.com/openRin/Rin.git
cd Rin
bun install
bun run db:migrate:local
bun run dev
```

Once running:

- Public blog: `http://localhost:4321`
- Admin panel (embedded): Run `bun run build:admin && bun run assemble:embedded-admin` once, then open `http://localhost:4321/admin/setup`.
- Admin panel (hot reload): Run `bun run dev:admin` in a second terminal.

## Next Steps

- Learn everyday writing and Admin workflows: [Blogger User Handbook](./user-handbook.md).
- Optimize free-tier usage, caching, and security: [Operational Best Practices](./best-practices.md).
- Explore all built-in capabilities: [Features Overview](../features.md).
- Serve public pages from R2 behind your own domain: [R2 Write-Through Mirror](../r2-mirror.md).
- Configure media storage, optional bindings, or Rin v0 migration: [Deploy Guide](./deploy.md).
- Install themes and plugins: [Community Plugins & Themes](./plugins.md) and [Plugin Architecture & Manifest](../plugins/overview.md).
- Connect scripts or AI clients: [API Tokens & MCP Server](./api-and-mcp.md).
