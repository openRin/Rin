# Deploy Rin

Rin runs as a **Unified Cloudflare Worker + D1 Free Tier** with zero required environment variables. A single Worker serves public SSR pages, the REST API (`/api/v1/*`), the MCP endpoint (`/api/mcp`), and the embedded Admin SPA (`/admin/*`).

---

## 1. One-Click Deploy to Cloudflare

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/openRin/Rin/tree/next)

Click the button above to fork Rin and deploy directly via Cloudflare Workers Builds. After deployment, visit `https://<your-worker>.workers.dev/admin/setup` to initialize your site.

---

## 2. Deploy via CLI

```bash
bun install
bun run deploy
```

Custom Worker or D1 database names:

```bash
WORKER_NAME=my-blog DB_NAME=my-blog-db bun run deploy
```

`bun run deploy` (`scripts/deploy-cf.ts`) automatically ensures the D1 database exists, enables read replication if available, preserves any existing Dashboard-added bindings, applies D1 migrations, syncs `RIN_PLUGINS`, builds Admin + Web, and deploys via Wrangler.

---

## 3. Deploy via GitHub Actions

1. Add repository secrets in **Settings → Secrets and variables → Actions → Secrets**:
   - `CLOUDFLARE_API_TOKEN` (Workers Scripts Edit, D1 Edit, Account Settings Read)
   - `CLOUDFLARE_ACCOUNT_ID`
2. *(Optional)* Connect the **GitHub App Plugin Manager** in **Admin → Modules** to manage `RIN_PLUGINS` and trigger deployments from the UI, or add a repository variable `RIN_PLUGINS` manually under **Variables** (see [Community Plugins Guide](./plugins.md)).
3. Run **Deploy to Cloudflare Workers** manually via `workflow_dispatch` (or push to `next`).
4. Open `https://<your-worker>.workers.dev/admin/setup` to initialize your administrator account and site settings.

---

## 4. Media Storage: Dynamic R2 Binding (No Rebuild Required) or S3

### Option A: Cloudflare R2 (Zero Rebuild)

You can bind an R2 bucket directly in the Cloudflare Dashboard at any time without modifying code or redeploying:

1. Open **Cloudflare Dashboard → Workers & Pages → your Worker → Settings → Bindings**.
2. Click **Add → R2 bucket**.
3. Set the **Variable name** to `MEDIA_BUCKET` (recommended, though Rin automatically detects any R2 bucket binding name) and select your bucket.
4. Save—uploads immediately go to R2, and `bun run deploy` automatically preserves your Dashboard binding on future deploys. If you also configure a custom R2 public domain in **Admin → Settings → Public Access Host**, Rin returns that domain; otherwise media is served safely via `/blob/<key>`.

### Option B: S3-Compatible Storage

Configure S3 credentials in **Admin → Settings → Media Storage (R2 / S3)**:

- **S3 Endpoint**, **Bucket**, **Region**, **Access Key ID**, **Secret Access Key**.
- **Force Path-Style**: Enable for MinIO, Tencent COS, or custom S3 providers that require `https://endpoint/bucket/key`.
- **Storage Folder Prefix** (`s3Folder`): Optional path prefix such as `uploads`.
- **Public Access Host**: Optional CDN/public domain. Leave empty to serve objects through Rin's `/blob/*` proxy.

---

## 5. Zero-Rebuild Optional Bindings & Turnstile

Rin automatically detects additional bindings added in **Cloudflare Dashboard → Workers & Pages → Settings → Bindings** (no rebuild required, and preserved across redeploys):

| Binding Type | Recommended Name | Purpose |
| :--- | :--- | :--- |
| **Workers AI** | `AI` | Free-tier AI summaries & batch translation fallback (`@cf/meta/llama-3.1-8b-instruct-fast`) when no external API key is set |
| **KV Namespace** | `CACHE_KV` | L2 edge cache backing PoP `caches.default` across data centers |
| **Queues** | `TASK_QUEUE` | Asynchronous queue for batch AI translation, summaries, and webhooks (falls back to `ctx.waitUntil()` when unbound) |
| **Images** | `IMAGES` | Cloudflare Images binding for media transformations |
| **Rate Limiter** | `RATE_LIMITER` | Edge rate limiting for public endpoints |
| **Analytics Engine** | `ANALYTICS_ENGINE` | Optional custom analytics dataset sink |

- **Cron Triggers (`triggers.crons`)**: Edit [`wrangler.jsonc`](../../../apps/web/wrangler.jsonc) if you want scheduled friend link health checks; otherwise trigger checks manually in **Admin → Friends**.
- **Cloudflare Turnstile**: Enable under **Admin → Settings → Moderation & Anti-Spam**, enter your Turnstile **Site Key** and **Secret Key**, and public comments + friend link applications are protected automatically.

---

## 6. Migrating from Rin v0 (`main`)

1. In your existing Rin v0 (`main`) Admin panel, export a full backup `.zip` archive (`rin-export-v1` containing entries, images, aliases, moments, comments, and friends).
2. In your new Rin instance, open **Admin → Importer → Rin Backup (.zip)**, select which data types to import, and upload the `.zip` archive.
