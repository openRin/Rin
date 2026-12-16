# Deploy Rin

Rin runs as a **Unified Cloudflare Worker + D1 Free Tier** with zero required environment variables. A single Worker serves public SSR pages, the REST API (`/api/v1/*`), the MCP endpoint (`/api/mcp`), and the embedded Admin SPA (`/admin/*`).

---

## 1. Fork + GitHub Actions (Recommended · 1-Param `SITE_DOMAIN` R2 Mirror)

This is the recommended production setup: set **just one variable (`SITE_DOMAIN`)**, and the deploy script automatically creates an isolated `<worker>-site` R2 mirror bucket, attaches the R2 Custom Domain, mounts the Worker only on `/api/*` (**0 Worker requests on reads**), uploads static assets, and configures the Free-Plan Transform & Cache Rules—while also enabling the Admin **GitHub App Plugin Manager**:

1. **Fork the repository**: Open [openRin/Rin](https://github.com/openRin/Rin), click **Fork**, and uncheck **"Copy the `main` branch only"** so the `next` branch is included.
2. Add repository secrets in **Settings → Secrets and variables → Actions → Secrets**:
   - `CLOUDFLARE_API_TOKEN` (recommended scopes: `Workers Scripts: Edit`, `D1: Edit`, `Workers R2 Storage: Edit`, `Zone / Transform Rules + Cache Rules: Edit`, `Account Settings: Read`)
   - `CLOUDFLARE_ACCOUNT_ID`
3. Set just **1 variable** in **Actions → Variables** to enable the R2 Write-Through Mirror:
   - `SITE_DOMAIN`: your primary domain (e.g. `blog.example.com`; omit it to fall back to `*.workers.dev` Asset-First mode)
   - *(All other settings are auto-derived and optional)*: `WORKER_NAME` (default `rin-next`), `DB_NAME` (default `rin-next`), `SITE_BUCKET_NAME` (default `<WORKER_NAME>-site`), `WORKER_CRONS`, `RIN_PLUGINS`.
4. Run **Deploy to Cloudflare Workers** manually via `workflow_dispatch` on `next`, or push to `next`.
5. Open `https://<SITE_DOMAIN>/admin/setup` to initialize your administrator account and site settings (visiting `https://<SITE_DOMAIN>/` also redirects to `/admin/setup` automatically).

---

## 2. Connect GitHub via Cloudflare Workers (Zero Secrets · Optional Dashboard R2 Mirror)

Deploy directly from the Cloudflare Dashboard with no GitHub Secrets required:

1. **Fork the repository** (uncheck **"Copy the `main` branch only"** to include `next`).
2. **Import repository**: In **Cloudflare Dashboard → Workers & Pages → Create → Import a repository**, select your fork and set **Production branch** to `next`.
3. **Build settings**:
   - **Build command**: `bun run build`
   - **Deploy command**: keep `npx wrangler deploy` (or set to `bun run deploy`)
   - *(Optional)* Add `RIN_PLUGINS` (for example `openRin/theme-shiue`) in build/environment variables to bundle community themes or plugins.
4. **Bind a D1 database**: Open **Worker → Settings → Bindings → Add → D1 database**, set **Variable name** to `DB`, and create or select a D1 database.
5. **Enable the recommended R2 Write-Through Mirror (Optional, Strongly Recommended)**:
   - Open **Worker → Settings → Bindings → Add → R2 bucket**, bind a dedicated cache bucket as `SITE_BUCKET` (**must be separate from `MEDIA_BUCKET`**), and set `SITE_DOMAIN=blog.example.com` in environment variables;
   - Attach a Custom Domain (`blog.example.com`) to `SITE_BUCKET` and mount the Worker Route **only** on `blog.example.com/api/*` (or use `bun run deploy` as Deploy command with a token that has R2 + Zone Rule permissions to automate this).
6. **Initialize your site**: Visit `https://<your-site>/admin/setup` to create the schema and admin account; if `SITE_BUCKET` is bound, run `POST /api/v1/admin/mirror/sync` once after setup to populate the initial mirror.

> When future updates introduce new database migrations, **Admin → Settings** displays a one-click **Apply Database Migrations** banner to upgrade your D1 schema safely.

---

## 3. Developer CLI

```bash
bun install
# Recommended: pass just SITE_DOMAIN to auto-provision the 0-Worker R2 Write-Through Mirror
SITE_DOMAIN=blog.example.com bun run deploy
```

`bun run deploy` (`scripts/deploy-cf.ts`) automatically ensures the D1 database and `SITE_BUCKET` (`<WORKER_NAME>-site`) exist, verifies `SITE_BUCKET` is isolated from `MEDIA_BUCKET`, attaches the R2 Custom Domain, configures Free-Plan Transform/Cache Rules, mounts the Worker on `/api/*` only, uploads static assets, and preserves Dashboard bindings.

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

### Recommended Architecture: Dual-R2 Write-Through Mirror (0-Worker Reads · Isolated Buckets)

All public HTML, feeds, sitemap, and static assets are served straight from **Cloudflare CDN + R2** (**0 Worker requests on reads**) with ~20ms write-through updates on publish/edit/delete:

1. **Strict 2-Bucket / 2-Origin Isolation** (prevents same-origin XSS):
   - **`SITE_BUCKET`** (auto-named `<WORKER_NAME>-site`) → bound to your primary site domain (`blog.example.com`) via R2 Custom Domain.
   - **`MEDIA_BUCKET`** (e.g. `rin-next-media`) → bound to a separate media domain (`media.example.com`, set as **Public Access Host** / `s3AccessHost` in **Admin → Settings**) or served via `/blob/*`.
   - **Worker Route** → mounted **only** on `blog.example.com/api/*`.
2. **Minimal configuration**: With `bun run deploy` or GitHub Actions, **only `SITE_DOMAIN=blog.example.com` is needed** (`SITE_BUCKET_NAME`, `CLOUDFLARE_ZONE_ID`, and `CLOUDFLARE_ZONE_NAME` are auto-resolved; run `SITE_DOMAIN=blog.example.com bun run mirror:sync-assets` anytime to re-upload static assets).
3. **Initial full sync**: After finishing `/admin/setup`, trigger `POST /api/v1/admin/mirror/sync` once (as `admin`) to populate existing pages, feeds, and sitemap in `SITE_BUCKET`. Subsequent publishes, edits, deletions, and comment moderations sync automatically.

- **Cron Triggers (`triggers.crons`)**: Edit [`wrangler.jsonc`](../../../wrangler.jsonc) if you want scheduled friend link health checks; otherwise trigger checks manually in **Admin → Friends**.
- **Cloudflare Turnstile**: Enable under **Admin → Settings → Moderation & Anti-Spam**, enter your Turnstile **Site Key** and **Secret Key**, and public comments + friend link applications are protected automatically.

---

## 6. Migrating from Rin v0 (`main`)

1. In your existing Rin v0 (`main`) Admin panel, export a full backup `.zip` archive (`rin-export-v1` containing entries, images, aliases, moments, comments, and friends).
2. In your new Rin instance, open **Admin → Importer → Rin Backup (.zip)**, select which data types to import, and upload the `.zip` archive.
