# Rin Next Deployment Guide

Rin Next is designed from the ground up to run **for free on Cloudflare Workers + D1**, with zero mandatory environment variables and zero Node-only dependencies.

---

## Option A — Default Unified Worker Deployment (Recommended)

In the default topology, a single Cloudflare Worker serves:
- **Reader SSR + Edge Cache + Islands** (`/`, `/post/*`, `/archive`, `/tags/*`, `/moments`, `/friends`, `/search`, `/rss.xml`, `/atom.xml`, `/feed.json`, `/sitemap.xml`)
- **Hono REST API** (`/api/v1/*`)
- **Embedded Admin SPA** (`/admin/*`, via Cloudflare Static Assets)

### Required Cloudflare Bindings (Free Tier)
1. **Cloudflare Workers**
2. **Cloudflare D1** (`DB` binding)

Nothing else is mandatory. On first visit, open `/admin/setup` (or click **Run setup** on the homepage banner) to configure your site title, default language, and initial administrator account.

### Deploying via GitHub Actions
1. Configure repository secrets under **Settings → Secrets and variables → Actions**:
   - `CLOUDFLARE_API_TOKEN` (Workers Scripts Edit + D1 Edit + Account Settings Read)
   - `CLOUDFLARE_ACCOUNT_ID`
2. Push to the `next` branch (or trigger **Deploy Rin Next** via `workflow_dispatch`).
3. [deploy-next.yml](../../.github/workflows/deploy-next.yml) automatically provisions D1 (`rin-next`), applies Drizzle migrations, builds embedded Admin + Astro SSR Worker, deploys `rin-next`, and runs smoke checks.

### Deploying Manually from Your Machine

```bash
bun install
bun run deploy
```

You can override the target Worker or D1 name cleanly:

```bash
WORKER_NAME=my-blog DB_NAME=my-blog-db bun run deploy
```

---

## Option B — Detached Frontend & Admin Deployment

If you want to host the Admin SPA on a separate origin (Cloudflare Pages, Vercel, Netlify, or static CDN) and keep the main Worker focused purely on Reader + API:

1. **Deploy Worker without embedded `/admin/*` assets**:
   ```bash
   RIN_DISABLE_EMBEDDED_ADMIN=true WORKER_NAME=rin-next DB_NAME=rin-next bun run deploy
   ```
2. **Build standalone Admin SPA** pointing at your Worker origin:
   ```bash
   RIN_ADMIN_BASE=/ VITE_API_BASE=https://your-worker.workers.dev bun run build:admin:standalone
   ```
   Upload `apps/admin/dist/` to Cloudflare Pages (or trigger the `Build / Deploy Detached Admin SPA` GitHub Actions workflow).
3. **Allow CORS origins**:
   Sign in to Admin (or configure via **Settings → Advanced / CORS**) and add your standalone Admin origin (e.g. `https://admin.example.com`) to the CORS allowlist. Detached Admin automatically switches to `Authorization: Bearer <token>` + refresh rotation.

---

## Optional Enhancements

Edit [wrangler.jsonc](../../apps/web/wrangler.jsonc) if you wish to add optional bindings:

- **Cloudflare R2 (`MEDIA_BUCKET`)**: Native edge media uploads served at `/blob/*`. Without R2, configure any S3-compatible provider in **Admin → Settings → Storage**.
- **Cloudflare Queues (`TASK_QUEUE`)**: Background execution for AI summaries and webhooks. Without Queues, Rin Next automatically falls back to `ctx.waitUntil()`.
- **Cron Triggers (`triggers.crons`)**: Periodic cleanup of expired sessions and automated friend-link health checks. Without Cron, trigger health checks anytime from **Admin → Friends**.
