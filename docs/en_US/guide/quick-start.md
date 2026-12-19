# Quick Start

With a GitHub account and a free Cloudflare account, you can launch your Rin blog in about **3 minutes**—no server, paid bindings, or mandatory environment variables required.

> [!TIP]
> Upgrading from legacy Rin v0.3.x (`legacy` branch)? Go straight to [Migrating from Rin v0.3.x](./migration-v0.md).

<details>
<summary>View the text-only 3-step deployment flow</summary>

[`openRin/rin-template`](https://github.com/openRin/rin-template) is the **only official installation and deployment method for users** (see the [Deploy Guide](./deploy.md) for full details):

1. Open [`openRin/rin-template`](https://github.com/openRin/rin-template) and click **Use this template** to create your own blog repository.
2. Add `CLOUDFLARE_API_TOKEN` (with **Workers Scripts**, **D1**, and **Queues** Edit permissions plus **Account Settings** Read) and `CLOUDFLARE_ACCOUNT_ID` under **Actions → Secrets**.
3. Run the deploy workflow. When it finishes, copy your `https://<worker>.<subdomain>.workers.dev` URL from the end of the deploy log (or Cloudflare Dashboard → **Workers & Pages**), verify `/api/v1/health`, and open `/admin/setup` to finish setup. When you are ready for a custom domain, add `SITE_DOMAIN=blog.example.com` under **Actions → Variables** and redeploy to enable [Static Page Cache](../r2-mirror.md).

</details>

<details>
<summary>Local Contributor Development</summary>

Cloning and building `openRin/Rin` from source (`main` branch) is strictly for contributors working on Rin core or built-in plugins. You will need [Bun](https://bun.sh/) (1.3 or newer):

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

</details>

## Next Steps

- Full token permissions, release channels, and media storage: [Deploy Guide](./deploy.md).
- Upgrading from Rin v0.3.x: [Migrating from Rin v0.3.x](./migration-v0.md).
- Everyday writing and Admin workflows: [User Handbook](./user-handbook.md).
- Free-tier optimization, caching, and security: [Best Practices](./best-practices.md).
- Product overview and comparison: [Core Features](../features.md).
- Serve public pages as static HTML from R2: [Static Page Cache](../r2-mirror.md).
- Install themes and plugins: [Install & Manage Plugins](./plugins.md) and [Architecture & Manifest](../plugins/overview.md).
- Connect scripts or AI clients: [API & MCP](./api-and-mcp.md).
