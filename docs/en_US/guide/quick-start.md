# Quick Start

Rin runs on the Cloudflare Workers, D1, and Queues free tier. You do not need your own server, paid bindings, or mandatory environment variables to get started.

## Deploy to Cloudflare

[`openRin/rin-template`](https://github.com/openRin/rin-template) is the **only official installation and deployment method for users** (see the [Deploy Guide](./deploy.md) for full details):

1. Open [`openRin/rin-template`](https://github.com/openRin/rin-template) and click **Use this template** to create your own blog repository.
2. Add `CLOUDFLARE_API_TOKEN` (with **Workers Scripts**, **D1**, and **Queues** Edit permissions plus **Account Settings** Read) and `CLOUDFLARE_ACCOUNT_ID` under **Actions → Secrets**.
3. Run the deploy workflow, copy your actual `https://<worker>.<subdomain>.workers.dev` URL printed at the end of the GitHub Actions deploy log (or shown in Cloudflare Dashboard → **Workers & Pages**), verify the Worker health check at `https://<worker>.<subdomain>.workers.dev/api/v1/health`, and open `https://<worker>.<subdomain>.workers.dev/admin/setup` to complete setup. If you have a custom domain, add `SITE_DOMAIN=blog.example.com` later to enable [Static Page Cache](../r2-mirror.md) (pre-renders public pages as static HTML in Cloudflare R2 for static-site speed with near-zero Worker CPU and D1 reads), then verify `https://blog.example.com/api/v1/health` and sign in at `https://blog.example.com/admin/setup` or `https://blog.example.com/admin/`.

> [!TIP]
> Upgrading from Rin v0 (`legacy` branch)? Follow the dedicated [Migrating from Rin v0.3.x](./migration-v0.md) guide.

## Contributor Local Development

Cloning and building `openRin/Rin` from source (`main` branch, source-only `dev`) is strictly for contributors working on Rin core or built-in plugins. You will need [Bun](https://bun.sh/) (1.3 or newer):

```bash
git clone https://github.com/openRin/Rin.git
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

- Full deployment walkthrough, release channels, and media storage: [Deploy Guide](./deploy.md).
- Upgrading from Rin v0.3.x (`legacy` branch): [Migrating from Rin v0.3.x](./migration-v0.md).
- Learn everyday writing and Admin workflows: [Blogger User Handbook](./user-handbook.md).
- Optimize free-tier usage, caching, and security: [Operational Best Practices](./best-practices.md).
- Explore all built-in capabilities: [Features Overview](../features.md).
- Serve public pages as static HTML from R2 behind your own domain: [Static Page Cache](../r2-mirror.md).
- Install themes and plugins: [Community Plugins & Themes](./plugins.md) and [Plugin Architecture & Manifest](../plugins/overview.md).
- Connect scripts or AI clients: [API Tokens & MCP Server](./api-and-mcp.md).
