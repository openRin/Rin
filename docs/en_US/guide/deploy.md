# Deploy Rin

Rin runs as a **Unified Cloudflare Worker + D1 Free Tier** with zero required environment variables. A single Worker serves public SSR pages, the REST API (`/api/v1/*`), the MCP endpoint (`/api/mcp`), and the embedded Admin SPA (`/admin/*`).

---

## 1. Connect GitHub via Cloudflare Workers (Recommended · Zero Secrets)

Deploy directly from the Cloudflare Dashboard with no GitHub Secrets or custom API tokens required:

1. **Fork the repository**: Open [openRin/Rin](https://github.com/openRin/Rin), click **Fork**, and uncheck **"Copy the `main` branch only"** so the `next` branch is included.
2. **Import repository**: In **Cloudflare Dashboard → Workers & Pages → Create → Import a repository**, select your fork and set **Production branch** to `next`.
3. **Build settings**:
   - **Build command**: `bun run build`
   - **Deploy command**: keep the default `npx wrangler deploy` (or set to `bun run deploy` if your Workers Builds token has `D1:Edit` permission)
   - *(Optional)* Add `RIN_PLUGINS` (for example `openRin/theme-shiue`) in build/environment variables to bundle community themes or plugins.
4. **Bind a D1 database**: Open **Worker → Settings → Bindings → Add → D1 database**, set **Variable name** to `DB`, and create or select a D1 database.
5. **Initialize your site**: Visit `https://<your-worker>.workers.dev/admin/setup` (visiting `/` on an empty database also redirects automatically to `/admin/setup`). Rin automatically creates the schema and records D1 migrations when you submit setup.

> When future updates introduce new database migrations, **Admin → Settings** displays a one-click **Apply Database Migrations** banner to upgrade your D1 schema safely.

---

## 2. Fork + GitHub Actions (Advanced · Admin Plugin Manager)

Choose this path if you want to install community themes/plugins from **Admin → Modules** via the **GitHub App Plugin Manager** and trigger automated rebuilds:

1. **Fork the repository** (uncheck **"Copy the `main` branch only"** to include `next`).
2. Add repository secrets in **Settings → Secrets and variables → Actions → Secrets**:
   - `CLOUDFLARE_API_TOKEN` (`Workers Scripts: Edit`, `D1: Edit`, `Account Settings: Read`)
   - `CLOUDFLARE_ACCOUNT_ID`
3. *(Optional)* Customize **Actions → Variables**:
   - `WORKER_NAME` (defaults to `rin-next`)
   - `DB_NAME` (defaults to `rin-next`)
   - `WORKER_CUSTOM_DOMAINS` (comma-separated custom domains, e.g. `blog.example.com`)
   - `WORKER_CRONS` (comma-separated cron expressions, e.g. `0 * * * *`)
   - `RIN_PLUGINS` (manual plugin list, or let the Admin GitHub App manage it automatically)
4. Run **Deploy to Cloudflare Workers** manually via `workflow_dispatch` on `next`, or push to `next`.
5. Open `https://<your-worker>.workers.dev/admin/setup` to initialize your administrator account and site settings.

---

## 3. Developer CLI

```bash
bun install
WORKER_NAME=my-blog DB_NAME=my-blog-db bun run deploy
```

`bun run deploy` (`scripts/deploy-cf.ts`) automatically ensures the D1 database exists, enables read replication if available, preserves any existing Dashboard-added bindings, applies D1 migrations, syncs `RIN_PLUGINS`, builds Admin + Web, and deploys via Wrangler.

---

## 4. Media Storage: Dynamic R2 Binding (No Rebuild Required) or S3

### Option A: Cloudflare R2 (Zero Rebuild)

You can bind an R2 bucket directly in the Cloudflare Dashboard at any time without modifying code or redeploying:

1. Open **Cloudflare Dashboard → Workers & Pages → your Worker → Settings → Bindings**.
2. Click **Add → R2 bucket**.
3. Set the **Variable name** to `MEDIA_BUCKET` (recommended; Rin auto-detects any R2 media binding except `SITE_BUCKET` / `MIRROR_BUCKET`) and select your media bucket.
4. Save—uploads immediately go to R2, and `bun run deploy` automatically preserves your Dashboard binding on future deploys. If you also configure a custom R2 public domain in **Admin → Settings → Public Access Host** (for example `https://media.example.com`), Rin returns that domain; otherwise media is served safely via `/blob/<key>`.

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
| **R2 Static Mirror** | `SITE_BUCKET` | Optional write-through static HTML/RSS mirror cache bucket (**must be strictly isolated from `MEDIA_BUCKET`** with separate buckets and separate origins, e.g. `blog.example.com` -> `SITE_BUCKET`, `media.example.com` -> `MEDIA_BUCKET`) |

### Optional: 0-Worker Read Mode (Dual-R2 Write-Through Mirror)

For ultra-high-traffic sites on the Cloudflare Free Tier, you can serve all public HTML, feeds, sitemap, and static assets directly from **Cloudflare CDN + R2** (**0 Worker requests on reads**) while keeping ~20ms live updates on publish/edit/delete:

1. **Strict 2-Bucket / 2-Origin Isolation** (prevents same-origin XSS):
   - **`SITE_BUCKET`** (e.g. `rin-next-site`) → bound to your primary site domain (`blog.example.com`) via R2 Custom Domain.
   - **`MEDIA_BUCKET`** (e.g. `rin-next-media`) → bound to a separate media domain (`media.example.com`, set as **Public Access Host** / `s3AccessHost` in **Admin → Settings**) or served via `/blob/*`.
   - **Worker Route** → mounted **only** on `blog.example.com/api/*`.
2. **Deploy with mirror variables**:

```bash
WORKER_MIRROR_DOMAINS=blog.example.com \
SITE_BUCKET_NAME=rin-next-site \
CLOUDFLARE_ZONE_ID=<your-zone-id> \
CLOUDFLARE_API_TOKEN=<your-api-token> \
bun run deploy
```

`deploy-cf.ts` automatically mounts the Worker only on `/api/*`, binds `SITE_BUCKET` (verifying it never shares a bucket name with `MEDIA_BUCKET`), uploads `apps/web/dist/client` static assets (or run `SITE_BUCKET_NAME=rin-next-site bun run mirror:sync-assets` anytime), and idempotently configures the 3 Free-Plan URL Rewrite Transform Rules + 1 Cache Rule on your zone.
3. **Initial full sync**: After setup, trigger `POST /api/v1/admin/mirror/sync` once (as `admin`) to populate existing pages, feeds, and sitemap in `SITE_BUCKET`. Subsequent publishes, edits, deletions, and comment moderations sync automatically.

- **Cron Triggers (`triggers.crons`)**: Edit [`wrangler.jsonc`](../../../wrangler.jsonc) if you want scheduled friend link health checks; otherwise trigger checks manually in **Admin → Friends**.
- **Cloudflare Turnstile**: Enable under **Admin → Settings → Moderation & Anti-Spam**, enter your Turnstile **Site Key** and **Secret Key**, and public comments + friend link applications are protected automatically.

---

## 6. Migrating from Rin v0 (`main`)

1. In your existing Rin v0 (`main`) Admin panel, export a full backup `.zip` archive (`rin-export-v1` containing entries, images, aliases, moments, comments, and friends).
2. In your new Rin instance, open **Admin → Importer → Rin Backup (.zip)**, select which data types to import, and upload the `.zip` archive.
