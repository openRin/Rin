# Quick Start

Get your own Rin blog running on **Cloudflare Workers + D1 Free Tier** in minutes—no server, no mandatory environment variables, and no paid bindings required.

## 1. Deploy to Cloudflare

Rin supports two standard deployment paths (see the full [Deploy Guide](./deploy.md)):

- **Connect GitHub via Cloudflare Workers (Recommended · Zero Secrets)**: Fork [openRin/Rin](https://github.com/openRin/Rin) (including the `next` branch), import the repository in the Cloudflare Dashboard (`next` branch, Build command `bun run build`, Deploy command `npx wrangler deploy`), bind a D1 database as `DB`, and open `https://<your-worker>.workers.dev/admin/setup` to auto-create tables and initialize your blog.
- **Fork + GitHub Actions (Advanced · Admin Plugin Manager)**: Fork the repository, add `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` in Actions Secrets, and run **Deploy to Cloudflare Workers** (`next`) for automated D1 provisioning/migrations and one-click community plugin installs via the Admin GitHub App.

---

## 2. Local Development

Prerequisites: [Bun](https://bun.sh/) (`>= 1.3`).

```bash
git clone -b next https://github.com/openRin/Rin.git
cd Rin
bun install
bun run db:migrate:local
bun run dev
```

- **Public blog**: Open `http://localhost:4321`
- **Admin panel**:
  - **Embedded mode**: Build & assemble Admin assets once (`bun run build:admin && bun run assemble:embedded-admin`), then visit `http://localhost:4321/admin/setup`.
  - **Hot-reload mode**: Run `bun run dev:admin` in a second terminal alongside `bun run dev`.

---

## 3. Next Steps

- **Deploy & Bindings**: Configure optional zero-rebuild Cloudflare bindings (R2, Workers AI, KV, Queues, Images, Rate Limiter, Analytics Engine), S3, or Rin v0 migration in the [Deploy Guide](./deploy.md).
- **Themes & Plugins**: Install community themes like `openRin/theme-shiue` via **Admin → Modules** or `RIN_PLUGINS` in the [Plugins Guide](./plugins.md).
- **API & AI Clients**: Create a Personal Access Token (`rin_pat_*`) and connect Claude Code / Cursor via `/api/mcp` in the [API & MCP Guide](./api-and-mcp.md).
