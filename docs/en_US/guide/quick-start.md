# Quick Start

Get your own Rin blog running on **Cloudflare Workers + D1 Free Tier** in minutes—no server, no mandatory environment variables, and no paid bindings required.

## 1. One-Click Deploy to Cloudflare

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/openRin/Rin/tree/next)

1. Click **Deploy to Cloudflare** above to clone Rin into your GitHub/GitLab account and provision the Worker + D1 database automatically.
2. Once the first deployment finishes, open `https://<your-worker>.workers.dev/admin/setup` to create your administrator account and initialize site settings.

> Need custom Worker/D1 names, GitHub Actions, R2/S3 media storage, or migration from Rin v0 (`main`)? See the full [Deploy Guide](./deploy.md).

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

- **Deploy & Bindings**: Configure optional zero-rebuild Cloudflare bindings (R2, Workers AI, KV, Queues, Images, Rate Limiter, Analytics Engine) or S3 in the [Deploy Guide](./deploy.md).
- **Themes & Plugins**: Install community themes like `openRin/theme-shiue` via **Admin → Modules** or `RIN_PLUGINS` in the [Plugins Guide](./plugins.md).
- **API & AI Clients**: Create a Personal Access Token (`rin_pat_*`) and connect Claude Code / Cursor via `/api/mcp` in the [API & MCP Guide](./api-and-mcp.md).
