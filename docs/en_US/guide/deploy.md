# Deploy Guide

Rin runs on **Cloudflare Workers + D1 Free Tier** and recommends **[R2 Write-Through Mirror](../r2-mirror.md)** for **0 Worker requests on reads**.

---

## 1. Fork + GitHub Actions (Recommended)

Set **just 1 variable (`SITE_DOMAIN`)** to automatically provision an isolated `<WORKER_NAME>-site` R2 mirror bucket, attach its Custom Domain, mount the Worker on `/api/*` only, upload static assets, and configure Free-Plan Transform & Cache Rules—while also enabling the Admin **GitHub App Plugin Manager**:

1. **Fork the repository**: Open [openRin/Rin](https://github.com/openRin/Rin), click **Fork**, and uncheck **"Copy the `main` branch only"** so `next` is included.
2. **Add Secrets** (**Settings → Secrets and variables → Actions → Secrets**):
   - `CLOUDFLARE_API_TOKEN` (`Workers Scripts: Edit`, `D1: Edit`, `Workers R2 Storage: Edit`, `Zone / Transform Rules + Cache Rules: Edit`, `Account Settings: Read`)
   - `CLOUDFLARE_ACCOUNT_ID`
3. **Add Variable** (**Actions → Variables**):
   - `SITE_DOMAIN`: your primary domain (e.g. `blog.example.com`)
   - *(All other settings are auto-derived and optional: `WORKER_NAME`, `DB_NAME`, `SITE_BUCKET_NAME`, `WORKER_CRONS`, `RIN_PLUGINS`)*
4. Trigger **Deploy to Cloudflare Workers** on `next`, or push a commit to `next`.
5. Open `https://<SITE_DOMAIN>/admin/setup` to initialize your admin account, then call `POST /api/v1/admin/mirror/sync` once to populate the initial mirror.

---

## 2. Cloudflare Workers Git Integration

For managing builds directly inside the Cloudflare Dashboard:

1. **Fork the repository** (uncheck **"Copy the `main` branch only"** to include `next`).
2. **Import repository**: In **Cloudflare Dashboard → Workers & Pages → Create → Import a repository**, select your fork and set **Production branch** to `next`.
3. **Build & deploy commands**:
   - **Build command**: `bun run build`
   - **Deploy command**: `bun run deploy`
4. **Bind D1**: Open **Worker → Settings → Bindings → Add → D1 database**, set **Variable name** to `DB`, and create or select a database.
5. **Enable R2 Write-Through Mirror (Recommended)**:
   - Open **Worker → Settings → Bindings → Add → R2 bucket**, bind a dedicated cache bucket as `SITE_BUCKET` (separate from `MEDIA_BUCKET`), and set `SITE_DOMAIN=blog.example.com`;
   - Attach a Custom Domain (`blog.example.com`) to `SITE_BUCKET` and set the Worker Route to `blog.example.com/api/*` only.
6. **Initialize**: Visit `https://<your-site>/admin/setup` (visiting `/` on an empty database also redirects there), then call `POST /api/v1/admin/mirror/sync` once to populate the initial mirror.

> When future updates add database migrations, **Admin → Settings** shows a one-click **Apply Database Migrations** banner.

---

## 3. Local CLI

```bash
bun install
SITE_DOMAIN=blog.example.com bun run deploy
```

`bun run deploy` (`scripts/deploy-cf.ts`) automatically provisions D1 and `SITE_BUCKET`, enforces dual-bucket isolation, attaches the R2 Custom Domain, configures Free-Plan Transform & Cache Rules, mounts the Worker on `/api/*` only, uploads static assets, and preserves Dashboard bindings.

---

## 4. Media Storage

### Cloudflare R2 (Recommended)

1. Open **Cloudflare Dashboard → Workers & Pages → your Worker → Settings → Bindings**.
2. Click **Add → R2 bucket**, set **Variable name** to `MEDIA_BUCKET` (never share the same bucket as `SITE_BUCKET`).
3. Set a separate media custom domain (e.g. `https://media.example.com`) in **Admin → Settings → Public Access Host**.

### S3-Compatible Storage

Configure **S3 Endpoint**, **Bucket**, **Region**, **Access Key ID**, **Secret Access Key**, and optionally **Force Path-Style**, **Storage Folder Prefix** (`s3Folder`), and a separate **Public Access Host** (`s3AccessHost`) under **Admin → Settings → Media Storage (R2 / S3)**.

---

## 5. Optional Bindings & Security

Rin auto-detects additional Dashboard bindings with zero rebuilds:

| Binding Type | Recommended Name | Purpose |
| :--- | :--- | :--- |
| **R2 Static Mirror** | `SITE_BUCKET` | Write-through static mirror cache (see [R2 Write-Through Mirror](../r2-mirror.md)) |
| **Workers AI** | `AI` | Free-tier AI summaries & batch translation fallback |
| **KV Namespace** | `CACHE_KV` | Cross-PoP L2 edge cache backing `caches.default` |
| **Queues** | `TASK_QUEUE` | Async queue for batch AI translation, summaries, and webhooks |
| **Images** | `IMAGES` | Cloudflare Images binding for media transformations |
| **Rate Limiter** | `RATE_LIMITER` | Edge rate limiting for public endpoints |
| **Analytics Engine** | `ANALYTICS_ENGINE` | Optional custom analytics dataset sink |

- **Cron Triggers (`triggers.crons`)**: Uncomment `triggers.crons` in [`wrangler.jsonc`](../../../wrangler.jsonc) for scheduled friend link health checks.
- **Cloudflare Turnstile**: Enter your Turnstile **Site Key** and **Secret Key** in **Admin → Settings → Moderation & Anti-Spam** to protect comments and friend applications.

---

## 6. Migrating from Rin v0

1. Export a full `.zip` backup (`rin-export-v1`) from your Rin v0 (`main`) Admin panel.
2. Upload it under **Admin → Importer → Rin Backup (.zip)** in your new instance.
