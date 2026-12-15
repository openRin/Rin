# Deploy Rin

Rin runs on **Cloudflare Workers + D1 Free Tier** with zero required environment variables.

---

## Option A: Unified Worker (Recommended)

A single Worker serves public pages, REST API (`/api/v1/*`), and the embedded Admin (`/admin/*`).

### 1. Deploy via CLI

```bash
bun install
bun run deploy
```

Custom names:

```bash
WORKER_NAME=my-blog DB_NAME=my-blog-db bun run deploy
```

`bun run deploy` automatically ensures the D1 database exists, enables read replication if available, runs migrations, builds Admin + Web, and deploys via Wrangler.

### 2. Deploy via GitHub Actions

1. Add repository secrets in **Settings → Secrets and variables → Actions**:
   - `CLOUDFLARE_API_TOKEN` (Workers Scripts Edit, D1 Edit, Account Settings Read)
   - `CLOUDFLARE_ACCOUNT_ID`
2. Run **Deploy to Cloudflare Workers** manually via `workflow_dispatch` (or push to the configured branch).
3. Open `https://<your-worker>.workers.dev/admin/setup` to initialize your admin account and site settings.

---

## Option B: Detached Admin SPA

Host `/admin` separately (Cloudflare Pages, Vercel, Netlify, or static CDN) while keeping the Worker focused on reader pages and API routes:

1. **Deploy Worker without embedded Admin**:
   ```bash
   RIN_DISABLE_EMBEDDED_ADMIN=true bun run deploy
   ```
2. **Build standalone Admin**:
   ```bash
   RIN_ADMIN_BASE=/ VITE_API_BASE=https://your-worker.workers.dev bun run build:admin:standalone
   ```
   Upload `apps/admin/dist/` to your static host.
3. **Enable CORS**: Add your standalone Admin origin under **Admin → Settings → CORS** so Bearer token login works cross-origin.

---

## Optional Bindings

Edit [wrangler.jsonc](../../apps/web/wrangler.jsonc) if you want extra Cloudflare bindings:

| Binding | Purpose | Fallback when omitted |
| :--- | :--- | :--- |
| `MEDIA_BUCKET` (R2) | Built-in `/blob/*` media storage | Any S3-compatible storage in Admin Settings |
| `TASK_QUEUE` (Queues) | Background AI summaries & webhooks | `ctx.waitUntil()` in the request handler |
| `triggers.crons` | Scheduled session cleanup & friend link checks | Manual health check button in Admin |
